'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Award,
  Calendar,
  Check,
  Clock,
  Download,
  Flame,
  Gift,
  Heart,
  Loader2,
  Pause,
  Play,
  Share2,
  Sparkles,
  Store,
  Trophy,
  X,
} from 'lucide-react'
import type { Business } from '@/types'
import type { FirestoreClient } from '@/lib/database'
import type {
  StoreWrappedGeneralStats,
  StoreWrappedPersonalStats,
  WrappedEntrySource,
  WrappedSlideKind,
} from '@/lib/store-wrapped'
import WrappedInlineAuthStep from './WrappedInlineAuthStep'

interface StoreWrappedModalProps {
  isOpen: boolean
  onClose: () => void
  business: Business
  storeStats: StoreWrappedGeneralStats
  user: FirestoreClient | null
  onRequestLogin?: () => void
  onInlineLoginSuccess?: (client: FirestoreClient) => void
  isLoginSidebarOpen?: boolean
  entrySource?: WrappedEntrySource
}

function hasStoredClientSession(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (localStorage.getItem('fuddi_shop_user')) return true
    if (localStorage.getItem('clientData')) return true
    const phone = localStorage.getItem('loginPhone')
    return Boolean(phone && phone.trim())
  } catch {
    return false
  }
}

const SLIDE_DURATION_MS = 6500

function useAnimatedNumber(target: number, active: boolean, durationMs = 950): number {
  const [value, setValue] = useState(0)

  useEffect(() => {
    if (!active) {
      setValue(target)
      return
    }
    if (target <= 0) {
      setValue(0)
      return
    }

    let rafId = 0
    const startMs = performance.now()
    const tick = (now: number) => {
      const elapsed = now - startMs
      const t = Math.min(1, elapsed / durationMs)
      const eased = 1 - Math.pow(1 - t, 3)
      setValue(Math.round(target * eased))
      if (t < 1) {
        rafId = requestAnimationFrame(tick)
      }
    }
    setValue(0)
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [target, active, durationMs])

  return value
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2
): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let current = ''
  for (let i = 0; i < words.length; i++) {
    const test = current ? `${current} ${words[i]}` : words[i]
    if (ctx.measureText(test).width <= maxWidth) {
      current = test
    } else {
      if (current) lines.push(current)
      current = words[i]
      if (lines.length === maxLines - 1) break
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  }
  return lines
}

async function generateWrappedPosterBlob(params: {
  business: Business
  storeStats: StoreWrappedGeneralStats
  personal: StoreWrappedPersonalStats | null
  firstName: string | null
}): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = 1080
  canvas.height = 1920
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const { business, storeStats, personal, firstName } = params

  // Fondo gradiente cálido Fuddi
  const grad = ctx.createLinearGradient(0, 0, 1080, 1920)
  grad.addColorStop(0, '#C11640')
  grad.addColorStop(0.55, '#9A1335')
  grad.addColorStop(1, '#1F1A17')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, 1080, 1920)

  // Halo decorativo cálido
  const halo = ctx.createRadialGradient(900, 260, 40, 900, 260, 520)
  halo.addColorStop(0, 'rgba(213, 119, 19, 0.45)')
  halo.addColorStop(1, 'rgba(213, 119, 19, 0)')
  ctx.fillStyle = halo
  ctx.fillRect(0, 0, 1080, 1920)

  // Pill superior
  drawRoundedRect(ctx, 320, 118, 440, 68, 34)
  ctx.fillStyle = 'rgba(255,255,255,0.18)'
  ctx.fill()
  ctx.fillStyle = '#FFFFFF'
  ctx.font = '800 30px "Plus Jakarta Sans", system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText(`WRAPPED ${storeStats.year}`, 540, 163)

  // Nombre de la tienda
  ctx.fillStyle = '#FFFFFF'
  ctx.font = '900 72px "Plus Jakarta Sans", system-ui, sans-serif'
  const storeLines = wrapCanvasText(ctx, business.name, 900, 2)
  let cursorY = 300
  for (let i = 0; i < storeLines.length; i++) {
    ctx.fillText(storeLines[i], 540, cursorY)
    cursorY += 84
  }

  // Tarjeta crema central
  const cardTop = cursorY + 40
  const cardHeight = 1080
  drawRoundedRect(ctx, 84, cardTop, 912, cardHeight, 56)
  ctx.fillStyle = '#F9F5E9'
  ctx.fill()

  // Contenido de la tarjeta
  let y = cardTop + 100
  if (personal && personal.ordersCount > 0) {
    ctx.fillStyle = '#6E655D'
    ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif'
    ctx.fillText(
      firstName ? `${firstName}, este fue tu año` : 'Este fue tu año',
      540,
      y
    )
    y += 126
    ctx.fillStyle = '#C11640'
    ctx.font = '900 132px "Plus Jakarta Sans", system-ui, sans-serif'
    ctx.fillText(personal.ordersCount.toLocaleString('es-EC'), 540, y)
    y += 58
    ctx.fillStyle = '#1F1A17'
    ctx.font = '800 40px "Plus Jakarta Sans", system-ui, sans-serif'
    ctx.fillText(
      personal.ordersCount === 1 ? 'pedido en 2026' : `pedidos en ${storeStats.year}`,
      540,
      y
    )
    if (personal.fanRank && personal.fanRank <= 10) {
      y += 72
      drawRoundedRect(ctx, 290, y - 40, 500, 62, 31)
      ctx.fillStyle = '#465945'
      ctx.fill()
      ctx.fillStyle = '#FFFFFF'
      ctx.font = '800 28px "Plus Jakarta Sans", system-ui, sans-serif'
      ctx.fillText(`Fan oficial #${personal.fanRank}`, 540, y)
    } else if (personal.topPercent) {
      y += 72
      drawRoundedRect(ctx, 280, y - 40, 520, 62, 31)
      ctx.fillStyle = '#465945'
      ctx.fill()
      ctx.fillStyle = '#FFFFFF'
      ctx.font = '800 28px "Plus Jakarta Sans", system-ui, sans-serif'
      ctx.fillText(`Top ${personal.topPercent}% de clientes`, 540, y)
    }
    y += 76
  } else {
    ctx.fillStyle = '#6E655D'
    ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif'
    ctx.fillText('Entre todos nos comimos', 540, y)
    y += 130
    ctx.fillStyle = '#C11640'
    ctx.font = '900 124px "Plus Jakarta Sans", system-ui, sans-serif'
    const bigNum =
      storeStats.signaturePiece && storeStats.signaturePiece.count >= 25
        ? storeStats.signaturePiece.count
        : storeStats.totalItemsSold
    ctx.fillText(bigNum.toLocaleString('es-EC'), 540, y)
    y += 62
    ctx.fillStyle = '#1F1A17'
    ctx.font = '800 42px "Plus Jakarta Sans", system-ui, sans-serif'
    const bigLabel =
      storeStats.signaturePiece && storeStats.signaturePiece.count >= 25
        ? `${storeStats.signaturePiece.label}`
        : 'platos disfrutados'
    ctx.fillText(bigLabel, 540, y)
    y += 86
  }

  // Divisor arena
  ctx.fillStyle = '#E8E1D3'
  ctx.fillRect(156, y, 768, 3)
  y += 76

  // Fila de stats de comunidad
  const drawStatBlock = (label: string, value: string, bx: number, by: number, w: number) => {
    drawRoundedRect(ctx, bx, by, w, 170, 32)
    ctx.fillStyle = '#FFFFFF'
    ctx.fill()
    ctx.strokeStyle = '#E8E1D3'
    ctx.lineWidth = 3
    ctx.stroke()

    ctx.textAlign = 'left'
    ctx.fillStyle = '#6E655D'
    ctx.font = '700 24px "Plus Jakarta Sans", system-ui, sans-serif'
    ctx.fillText(label.toUpperCase(), bx + 34, by + 56)

    ctx.fillStyle = '#1F1A17'
    ctx.font = '900 34px "Plus Jakarta Sans", system-ui, sans-serif'
    const valLines = wrapCanvasText(ctx, value, w - 68, 2)
    let vy = by + 108
    for (let i = 0; i < valLines.length; i++) {
      ctx.fillText(valLines[i], bx + 34, vy)
      vy += 42
    }
    ctx.textAlign = 'center'
  }

  const hasPersonalStats = Boolean(personal && personal.ordersCount > 0)
  const stat1Label = hasPersonalStats
    ? 'Tu favorito #1'
    : storeStats.topCombo
    ? 'Combo #1'
    : 'Favorito #1'
  const stat1Value = hasPersonalStats
    ? personal!.favoriteItem?.name ||
      storeStats.topCombo?.name ||
      storeStats.topProduct?.name ||
      `${personal!.ordersCount} pedidos`
    : storeStats.topCombo?.name || storeStats.topProduct?.name || `${storeStats.totalOrders} pedidos`
  drawStatBlock(stat1Label, stat1Value, 148, y, 784)
  y += 206

  const stat2Label = hasPersonalStats
    ? personal!.signatureUnits > 0 && personal!.signatureLabel
      ? `Tus ${personal!.signatureLabel}`
      : 'Tus platos'
    : 'Pedidos de la comunidad'
  const stat2Value = hasPersonalStats
    ? personal!.signatureUnits > 0
      ? `${personal!.signatureUnits.toLocaleString('es-EC')} unidades`
      : `${personal!.totalItems.toLocaleString('es-EC')} platos`
    : `${storeStats.totalOrders.toLocaleString('es-EC')} pedidos`
  drawStatBlock(stat2Label, stat2Value, 148, y, 376)

  const stat3Label =
    hasPersonalStats && personal!.foodiePersona
      ? 'Tu perfil'
      : 'Mes récord'
  const stat3Value =
    hasPersonalStats && personal!.foodiePersona
      ? personal!.foodiePersona.title
      : storeStats.busiestMonth?.label || `${storeStats.year}`
  drawStatBlock(stat3Label, stat3Value, 556, y, 376)

  // Pie de página
  ctx.fillStyle = 'rgba(255,255,255,0.9)'
  ctx.font = '800 36px "Plus Jakarta Sans", system-ui, sans-serif'
  ctx.fillText(`fuddi.shop/${storeStats.businessUsername}`, 540, 1785)
  ctx.fillStyle = 'rgba(255,255,255,0.68)'
  ctx.font = '600 26px "Plus Jakarta Sans", system-ui, sans-serif'
  ctx.fillText('Mira el tuyo en Fuddi', 540, 1835)

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png')
  })
}

export default function StoreWrappedModal({
  isOpen,
  onClose,
  business,
  storeStats,
  user,
  onRequestLogin,
  onInlineLoginSuccess,
  isLoginSidebarOpen = false,
  entrySource = 'banner',
}: StoreWrappedModalProps) {
  const [inlineAuthUser, setInlineAuthUser] = useState<FirestoreClient | null>(null)
  const activeUser = user || inlineAuthUser

  const [showInlineAuth, setShowInlineAuth] = useState<boolean>(() =>
    Boolean(isOpen && !user && !hasStoredClientSession())
  )
  const [inlineAuthSubStep, setInlineAuthSubStep] = useState(false)
  const authOriginRef = useRef<'initial_gate' | 'guest_slide'>('initial_gate')

  const [activeIndex, setActiveIndex] = useState(0)
  const [isPaused, setIsPaused] = useState(false)
  const [isHolding, setIsHolding] = useState(false)
  const [progress, setProgress] = useState(0)

  const [personal, setPersonal] = useState<StoreWrappedPersonalStats | null>(null)
  const [personalLoading, setPersonalLoading] = useState(false)
  const [personalError, setPersonalError] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)
  const [shareToast, setShareToast] = useState<string | null>(null)
  const [savingPoster, setSavingPoster] = useState(false)

  const additionalPhonesKey = useMemo(
    () => (Array.isArray(activeUser?.additionalPhones) ? activeUser!.additionalPhones.join(',') : ''),
    [activeUser?.additionalPhones]
  )

  // Si el usuario ya está autenticado (o se hidrató sesión), cerrar el gate inline
  useEffect(() => {
    if (activeUser && showInlineAuth) {
      setShowInlineAuth(false)
      setInlineAuthSubStep(false)
    }
  }, [activeUser, showInlineAuth])

  const touchStartXRef = useRef<number | null>(null)
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const didHoldRef = useRef(false)
  const progressRef = useRef(0)
  const lastFetchedUserKeyRef = useRef<string | null>(null)

  // Refs de analítica de visualización del Wrapped
  const viewIdRef = useRef<string>('')
  const visitorIdRef = useRef<string>('')
  const openedAtRef = useRef<number>(0)
  const maxSlideIndexRef = useRef<number>(0)
  const maxSlideKeyRef = useRef<WrappedSlideKind>('cover')
  const visitedSlidesRef = useRef<Set<WrappedSlideKind>>(new Set<WrappedSlideKind>(['cover']))
  const sharedRef = useRef<boolean>(false)
  const downloadedRef = useRef<boolean>(false)
  const loginClickedRef = useRef<boolean>(false)
  const lastSentFingerprintRef = useRef<string>('')
  const lastSentAtRef = useRef<number>(0)
  const trackDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wasLoggedInRef = useRef<boolean>(Boolean(activeUser?.id || activeUser?.celular))
  const businessRef = useRef(business)
  businessRef.current = business
  const storeStatsRef = useRef(storeStats)
  storeStatsRef.current = storeStats
  const entrySourceRef = useRef<WrappedEntrySource>(entrySource)
  entrySourceRef.current = entrySource
  const userRef = useRef(activeUser)
  userRef.current = activeUser
  const personalRef = useRef(personal)
  personalRef.current = personal
  const personalLoadingRef = useRef(personalLoading)
  personalLoadingRef.current = personalLoading
  const showInlineAuthRef = useRef(showInlineAuth)
  showInlineAuthRef.current = showInlineAuth

  const firstName = useMemo(() => {
    const raw = personal?.clientFirstName || activeUser?.nombres || ''
    const trimmed = raw.trim()
    if (!trimmed) return null
    return trimmed.split(/\s+/)[0] || null
  }, [personal?.clientFirstName, activeUser?.nombres])

  // Bloqueo de scroll de fondo
  useEffect(() => {
    if (!isOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [isOpen])

  // Cargar datos personales cuando el usuario está logueado o inicia sesión
  useEffect(() => {
    if (!isOpen || !business?.id) return
    if (!activeUser?.id && !activeUser?.celular) {
      setPersonal(null)
      setPersonalError(false)
      setPersonalLoading(false)
      lastFetchedUserKeyRef.current = null
      return
    }

    const fetchKey = `${business.id}_${activeUser.id || ''}_${activeUser.celular || ''}_${additionalPhonesKey}`
    if (lastFetchedUserKeyRef.current === fetchKey) return

    let cancelled = false
    const controller = new AbortController()
    setPersonalLoading(true)
    setPersonalError(false)

    fetch('/api/store/wrapped', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        businessId: business.id,
        clientId: activeUser.id || undefined,
        phone: activeUser.celular || undefined,
        additionalPhones: activeUser.additionalPhones,
      }),
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`)
        }
        return res.json()
      })
      .then((payload) => {
        if (cancelled) return
        if (payload?.ok && payload?.personal) {
          lastFetchedUserKeyRef.current = fetchKey
          setPersonal(payload.personal as StoreWrappedPersonalStats)
          setPersonalError(false)
        } else {
          setPersonalError(true)
        }
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return
        console.warn('Error cargando Wrapped personal:', err)
        setPersonalError(true)
      })
      .finally(() => {
        if (!cancelled) setPersonalLoading(false)
      })

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [isOpen, business.id, activeUser?.id, activeUser?.celular, additionalPhonesKey, retryNonce])

  const slides: WrappedSlideKind[] = useMemo(() => {
    const list: WrappedSlideKind[] = ['cover', 'community_number', 'top_item', 'rhythm']
    if (activeUser && personal && personal.ordersCount > 0) {
      list.push('personal_summary', 'personal_favorite')
    } else if (!activeUser) {
      list.push('guest_cta')
    } else {
      list.push('empty_personal')
    }
    list.push('poster')
    return list
  }, [activeUser, personal])

  const currentSlide = slides[Math.min(activeIndex, slides.length - 1)] || 'cover'
  const totalSlides = slides.length

  const currentSlideRef = useRef<WrappedSlideKind>(currentSlide)
  currentSlideRef.current = currentSlide
  const activeIndexRef = useRef<number>(activeIndex)
  activeIndexRef.current = activeIndex
  const totalSlidesRef = useRef<number>(totalSlides)
  totalSlidesRef.current = totalSlides

  const buildTrackPayload = useCallback(() => {
    const viewId = viewIdRef.current
    if (!viewId) return null
    const u = userRef.current
    const p = personalRef.current
    const biz = businessRef.current
    const stats = storeStatsRef.current
    const isInitialLoginGate = Boolean(
      showInlineAuthRef.current &&
        authOriginRef.current === 'initial_gate' &&
        !u?.id &&
        !u?.celular
    )
    const visited = isInitialLoginGate
      ? (['guest_cta'] as WrappedSlideKind[])
      : Array.from(visitedSlidesRef.current)
    const maxIdx = isInitialLoginGate ? 0 : Math.max(0, maxSlideIndexRef.current)
    const maxKey: WrappedSlideKind = isInitialLoginGate ? 'guest_cta' : maxSlideKeyRef.current
    const slideKeyNow: WrappedSlideKind = isInitialLoginGate
      ? 'guest_cta'
      : currentSlideRef.current
    const currentIdxNow = isInitialLoginGate
      ? 0
      : Math.min(activeIndexRef.current, totalSlidesRef.current - 1)
    const completed = !isInitialLoginGate && visited.indexOf('poster') !== -1
    const durationMs = openedAtRef.current > 0 ? Math.max(0, Date.now() - openedAtRef.current) : 0
    const isLoggedIn = Boolean(u?.id || u?.celular)
    const hasPersonalData = Boolean(p && p.ordersCount > 0)
    const personalOrdersCount = p ? p.ordersCount : null

    const payload = {
      viewId,
      businessId: biz.id,
      businessName: biz.name,
      businessUsername: stats.businessUsername || biz.username || '',
      year: stats.year,
      entrySource: entrySourceRef.current,
      visitorId: visitorIdRef.current || null,
      isLoggedIn,
      clientId: u?.id || null,
      clientName: u?.nombres || p?.clientFirstName || null,
      phone: u?.celular || null,
      hasPersonalData,
      personalOrdersCount,
      currentSlideKey: slideKeyNow,
      currentSlideIndex: currentIdxNow,
      maxSlideIndex: maxIdx,
      maxSlideKey: maxKey,
      totalSlides: totalSlidesRef.current,
      visitedSlides: visited,
      completed,
      shared: sharedRef.current,
      downloadedPoster: downloadedRef.current,
      loginClicked: loginClickedRef.current,
      durationMs,
    }

    const fingerprint = [
      viewId,
      u?.id || '',
      u?.celular || '',
      hasPersonalData ? '1' : '0',
      personalOrdersCount ?? '',
      maxIdx,
      maxKey,
      visited.join(','),
      completed ? '1' : '0',
      sharedRef.current ? '1' : '0',
      downloadedRef.current ? '1' : '0',
      loginClickedRef.current ? '1' : '0',
      totalSlidesRef.current,
    ].join('|')

    return { payload, fingerprint }
  }, [])

  const sendTrackNow = useCallback(
    (useBeacon = false, forceForDuration = false) => {
      const built = buildTrackPayload()
      if (!built) return
      const now = Date.now()
      const fingerprintChanged = built.fingerprint !== lastSentFingerprintRef.current
      const durationElapsed = now - lastSentAtRef.current >= 3000
      if (!fingerprintChanged && !(forceForDuration && durationElapsed)) return

      lastSentFingerprintRef.current = built.fingerprint
      lastSentAtRef.current = now
      const bodyStr = JSON.stringify(built.payload)

      try {
        if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          const sent = navigator.sendBeacon(
            '/api/store/wrapped/track',
            new Blob([bodyStr], { type: 'application/json' })
          )
          if (sent) return
        }
        void fetch('/api/store/wrapped/track', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr,
          keepalive: true,
        }).catch(() => {})
      } catch {
        // Tracking silencioso
      }
    },
    [buildTrackPayload]
  )

  const scheduleTrack = useCallback(
    (immediate = false) => {
      if (trackDebounceRef.current) {
        clearTimeout(trackDebounceRef.current)
        trackDebounceRef.current = null
      }
      if (immediate) {
        sendTrackNow(false, false)
        return
      }
      trackDebounceRef.current = setTimeout(() => {
        trackDebounceRef.current = null
        sendTrackNow(false, false)
      }, 400)
    },
    [sendTrackNow]
  )

  // Inicializar sesión de tracking cuando se abre el modal y asegurar flush al cerrar o salir
  useEffect(() => {
    if (!isOpen) return

    let visitorId = ''
    try {
      const existingVid = localStorage.getItem('fuddi_wrapped_visitor_id')
      if (existingVid) {
        visitorId = existingVid
      } else {
        visitorId = `vis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
        localStorage.setItem('fuddi_wrapped_visitor_id', visitorId)
      }
    } catch {
      visitorId = `vis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    }

    viewIdRef.current = `wv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    visitorIdRef.current = visitorId
    openedAtRef.current = Date.now()
    maxSlideIndexRef.current = 0
    maxSlideKeyRef.current = 'cover'
    visitedSlidesRef.current = new Set<WrappedSlideKind>(['cover'])
    sharedRef.current = false
    downloadedRef.current = false
    loginClickedRef.current = false
    lastSentFingerprintRef.current = ''
    lastSentAtRef.current = 0
    wasLoggedInRef.current = Boolean(userRef.current?.id || userRef.current?.celular)

    const onPageHide = () => {
      sendTrackNow(true, true)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        sendTrackNow(true, true)
      }
    }

    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      if (trackDebounceRef.current) {
        clearTimeout(trackDebounceRef.current)
        trackDebounceRef.current = null
      }
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      sendTrackNow(true, true)
    }
  }, [isOpen, business.id, sendTrackNow])

  // Registrar avance de diapositiva y cambios de sesión / datos personales
  useEffect(() => {
    if (!isOpen || !viewIdRef.current) return
    if (currentSlide === 'empty_personal' && personalLoading) return

    const clampedIndex = Math.max(0, Math.min(activeIndex, totalSlides - 1))
    visitedSlidesRef.current.add(currentSlide)

    if (clampedIndex > maxSlideIndexRef.current) {
      maxSlideIndexRef.current = clampedIndex
      maxSlideKeyRef.current = currentSlide
    } else if (
      clampedIndex === maxSlideIndexRef.current &&
      (maxSlideKeyRef.current === 'empty_personal' || maxSlideKeyRef.current === 'guest_cta') &&
      currentSlide === 'personal_summary'
    ) {
      maxSlideKeyRef.current = currentSlide
    }

    const nowLoggedIn = Boolean(activeUser?.id || activeUser?.celular)
    const justLoggedIn = !wasLoggedInRef.current && nowLoggedIn
    wasLoggedInRef.current = nowLoggedIn

    if (showInlineAuth && authOriginRef.current === 'initial_gate' && !nowLoggedIn) {
      scheduleTrack(lastSentFingerprintRef.current === '')
      return
    }

    const shouldFlushNow =
      justLoggedIn || currentSlide === 'poster' || lastSentFingerprintRef.current === ''
    scheduleTrack(shouldFlushNow)
  }, [
    isOpen,
    showInlineAuth,
    activeIndex,
    totalSlides,
    currentSlide,
    personalLoading,
    activeUser?.id,
    activeUser?.celular,
    personal?.ordersCount,
    scheduleTrack,
  ])

  const goToSlide = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(totalSlides - 1, index))
      setActiveIndex(clamped)
      setProgress(0)
      progressRef.current = 0
    },
    [totalSlides]
  )

  const goNext = useCallback(() => {
    if (activeIndex < totalSlides - 1) {
      goToSlide(activeIndex + 1)
    }
  }, [activeIndex, totalSlides, goToSlide])

  const goPrev = useCallback(() => {
    if (activeIndex > 0) {
      goToSlide(activeIndex - 1)
    }
  }, [activeIndex, goToSlide])

  // Resetear progreso cuando cambia el tipo de slide (ej. de carga a personal_summary)
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
  }, [currentSlide])

  // Auto-avance suave con requestAnimationFrame
  useEffect(() => {
    if (!isOpen || isPaused || isHolding || isLoginSidebarOpen || showInlineAuth) return
    if (personalLoading && currentSlide === 'empty_personal') return
    if (activeIndex >= totalSlides - 1) {
      setProgress(1)
      return
    }

    let rafId = 0
    let lastTime = performance.now()

    const tick = (now: number) => {
      const delta = now - lastTime
      lastTime = now
      const next = Math.min(1, progressRef.current + delta / SLIDE_DURATION_MS)
      progressRef.current = next
      setProgress(next)
      if (next >= 1) {
        setActiveIndex((prev) => Math.min(totalSlides - 1, prev + 1))
        progressRef.current = 0
        setProgress(0)
      } else {
        rafId = requestAnimationFrame(tick)
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [isOpen, isPaused, isHolding, isLoginSidebarOpen, showInlineAuth, personalLoading, currentSlide, activeIndex, totalSlides])

  // Navegación por teclado (pausada cuando UserSidebar o login inline están abiertos)
  useEffect(() => {
    if (!isOpen || isLoginSidebarOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (showInlineAuth) {
        if (e.key === 'Escape' && !inlineAuthSubStep) {
          onClose()
        }
        return
      }
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (e.key === 'Escape') {
        onClose()
      } else if (e.key === 'ArrowRight') {
        goNext()
      } else if (e.key === 'ArrowLeft') {
        goPrev()
      } else if (e.key === ' ') {
        e.preventDefault()
        setIsPaused((prev) => !prev)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, isLoginSidebarOpen, showInlineAuth, inlineAuthSubStep, onClose, goNext, goPrev])

  // Números animados
  const showSignatureBig = Boolean(
    storeStats.signaturePiece && storeStats.signaturePiece.count >= 25
  )
  const communityHeroNumber = showSignatureBig
    ? storeStats.signaturePiece!.count
    : storeStats.totalItemsSold
  const animatedCommunityNumber = useAnimatedNumber(
    communityHeroNumber,
    currentSlide === 'community_number'
  )
  const animatedTotalOrders = useAnimatedNumber(storeStats.totalOrders, currentSlide === 'cover')
  const animatedPersonalOrders = useAnimatedNumber(
    personal?.ordersCount || 0,
    currentSlide === 'personal_summary'
  )
  const animatedPersonalSignature = useAnimatedNumber(
    personal?.signatureUnits || 0,
    currentSlide === 'personal_summary'
  )

  const showToast = useCallback((msg: string) => {
    setShareToast(msg)
    setTimeout(() => setShareToast(null), 2600)
  }, [])

  const handleShare = useCallback(async () => {
    sharedRef.current = true
    sendTrackNow(false, false)

    const shareUrl = `${window.location.origin}/${storeStats.businessUsername}?wrapped=1`
    const summaryText =
      personal && personal.ordersCount > 0
        ? `Mi Wrapped ${storeStats.year} en ${business.name}: hice ${personal.ordersCount} ${
            personal.ordersCount === 1 ? 'pedido' : 'pedidos'
          }${
            personal.signatureUnits > 0 && personal.signatureLabel
              ? ` y me comí ${personal.signatureUnits} ${personal.signatureLabel}`
              : ''
          }! Mira el tuyo:`
        : `Mira el Wrapped ${storeStats.year} de ${business.name}: entre todos nos comimos ${communityHeroNumber.toLocaleString(
            'es-EC'
          )} ${showSignatureBig ? storeStats.signaturePiece!.label : 'platos'} este año.`

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: `Wrapped ${storeStats.year} · ${business.name}`,
          text: summaryText,
          url: shareUrl,
        })
        return
      } catch {
        // Fallback a portapapeles
      }
    }

    try {
      await navigator.clipboard.writeText(`${summaryText} ${shareUrl}`)
      showToast('¡Enlace copiado para compartir!')
    } catch {
      showToast('No se pudo copiar el enlace')
    }
  }, [storeStats, business.name, personal, communityHeroNumber, showSignatureBig, showToast, sendTrackNow])

  const handleDownloadPoster = useCallback(async () => {
    if (savingPoster) return
    setSavingPoster(true)
    try {
      const blob = await generateWrappedPosterBlob({
        business,
        storeStats,
        personal,
        firstName,
      })
      if (!blob) {
        showToast('No se pudo generar la imagen')
        return
      }
      downloadedRef.current = true
      sendTrackNow(false, false)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `wrapped-${storeStats.businessUsername}-${storeStats.year}.png`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      showToast('¡Imagen guardada para tus Stories!')
    } catch (err) {
      console.error('Error generando poster Wrapped:', err)
      showToast('Error al generar la imagen')
    } finally {
      setSavingPoster(false)
    }
  }, [savingPoster, business, storeStats, personal, firstName, showToast, sendTrackNow])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (showInlineAuth) return
    if ((e.target as HTMLElement).closest('button, a')) return
    didHoldRef.current = false
    holdTimerRef.current = setTimeout(() => {
      didHoldRef.current = true
      setIsHolding(true)
    }, 180)
  }

  const handlePointerUp = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setIsHolding(false)
  }

  const handleTapZoneClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (showInlineAuth) return
    if (didHoldRef.current) {
      didHoldRef.current = false
      return
    }
    if ((e.target as HTMLElement).closest('button, a')) return
    const rect = e.currentTarget.getBoundingClientRect()
    const xRatio = (e.clientX - rect.left) / rect.width
    if (xRatio < 0.3) {
      goPrev()
    } else {
      goNext()
    }
  }

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (showInlineAuth) return
    touchStartXRef.current = e.touches[0]?.clientX ?? null
  }

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (showInlineAuth) return
    if (touchStartXRef.current === null) return
    const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current
    const delta = endX - touchStartXRef.current
    touchStartXRef.current = null
    if (Math.abs(delta) > 50) {
      if (delta < 0) goNext()
      else goPrev()
    }
  }

  const isLightSlide =
    showInlineAuth ||
    currentSlide === 'community_number' ||
    currentSlide === 'personal_favorite' ||
    currentSlide === 'guest_cta' ||
    currentSlide === 'empty_personal'

  const slideBgClass = showInlineAuth
    ? 'bg-white text-[#1F1A17]'
    : currentSlide === 'cover'
    ? 'bg-gradient-to-br from-[#C11640] via-[#A31135] to-[#6B0B24] text-white'
    : currentSlide === 'community_number'
    ? 'bg-[#F9F5E9] text-[#1F1A17]'
    : currentSlide === 'top_item'
    ? 'bg-gradient-to-br from-[#465945] via-[#374736] to-[#232F22] text-white'
    : currentSlide === 'rhythm'
    ? 'bg-gradient-to-br from-[#C96C0F] via-[#B85E0B] to-[#8F4308] text-white'
    : currentSlide === 'personal_summary'
    ? 'bg-gradient-to-br from-[#1F1A17] via-[#2C231D] to-[#4A1C24] text-white'
    : currentSlide === 'poster'
    ? 'bg-gradient-to-br from-[#C11640] via-[#9E1436] to-[#1F1A17] text-white'
    : 'bg-[#F9F5E9] text-[#1F1A17]'

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-[95] bg-[#1F1A17]/85 backdrop-blur-md flex items-center justify-center sm:p-4 animate-in fade-in duration-200"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Wrapped ${storeStats.year} de ${business.name}`}
    >
      {/* Toast flotante */}
      {shareToast && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[105] bg-white text-[#1F1A17] border border-[#E8E1D3] px-4 py-2.5 rounded-full shadow-xl flex items-center gap-2 text-xs font-extrabold">
          <Check size={14} className="text-[#465945]" />
          <span>{shareToast}</span>
        </div>
      )}

      {/* Marco Story */}
      <div
        onClick={(e) => e.stopPropagation()}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        className={`relative w-full h-full sm:max-w-[420px] sm:h-[min(780px,92vh)] sm:rounded-[32px] overflow-hidden shadow-2xl select-none flex flex-col transition-colors duration-500 ${slideBgClass}`}
      >
        {/* Decoración cálida de fondo */}
        {!showInlineAuth && (
          <>
            <div
              className="pointer-events-none absolute -top-20 -right-16 w-64 h-64 rounded-full bg-white/10 blur-3xl"
              aria-hidden="true"
            />
            <div
              className="pointer-events-none absolute -bottom-24 -left-16 w-72 h-72 rounded-full bg-[#D57713]/20 blur-3xl"
              aria-hidden="true"
            />
          </>
        )}

        {/* Cabecera + Barras de progreso */}
        <div className="relative z-20 px-4 pt-4 sm:pt-5 pb-2 space-y-3">
          {!showInlineAuth && (
            <div className="flex items-center gap-1.5">
              {slides.map((kind, idx) => {
                const fillPct =
                  idx < activeIndex ? 100 : idx === activeIndex ? Math.round(progress * 100) : 0
                return (
                  <button
                    key={`${kind}-${idx}`}
                    type="button"
                    aria-label={`Ir a historia ${idx + 1}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      goToSlide(idx)
                    }}
                    className="!min-h-[16px] flex-1 py-1.5 flex items-center cursor-pointer"
                  >
                    <div
                      className={`w-full h-1 rounded-full overflow-hidden ${
                        isLightSlide ? 'bg-[#1F1A17]/15' : 'bg-white/25'
                      }`}
                    >
                      <div
                        className={`h-full rounded-full transition-[width] duration-75 ${
                          isLightSlide ? 'bg-[#C11640]' : 'bg-white'
                        }`}
                        style={{ width: `${fillPct}%` }}
                      />
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-8 h-8 rounded-full overflow-hidden flex items-center justify-center flex-shrink-0 border ${
                  isLightSlide
                    ? 'bg-white border-[#E8E1D3] text-[#C11640]'
                    : 'bg-white/20 border-white/30 text-white'
                }`}
              >
                {business.image ? (
                  <img
                    src={business.image}
                    alt={business.name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Store size={15} />
                )}
              </div>
              <div className="min-w-0">
                <p
                  className={`text-xs font-black tracking-tight leading-none truncate ${
                    isLightSlide ? 'text-[#1F1A17]' : 'text-white'
                  }`}
                >
                  {business.name}
                </p>
                <p
                  className={`text-[10px] font-semibold mt-0.5 leading-none ${
                    isLightSlide ? 'text-[#6E655D]' : 'text-white/80'
                  }`}
                >
                  Wrapped {storeStats.year}
                  {personalLoading ? ' · Cargando tus datos...' : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-shrink-0">
              {!showInlineAuth && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setIsPaused((prev) => !prev)
                  }}
                  aria-label={isPaused ? 'Reanudar' : 'Pausar'}
                  className={`w-8 h-8 !min-h-[34px] rounded-full flex items-center justify-center transition-colors ${
                    isLightSlide
                      ? 'bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                      : 'bg-white/15 text-white hover:bg-white/25'
                  }`}
                >
                  {isPaused ? <Play size={14} /> : <Pause size={14} />}
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onClose()
                }}
                aria-label="Cerrar Wrapped"
                className={`w-8 h-8 !min-h-[34px] rounded-full flex items-center justify-center transition-colors ${
                  isLightSlide
                    ? 'bg-white border border-[#E8E1D3] text-[#1F1A17] hover:bg-[#F2ECE0]'
                    : 'bg-white/15 text-white hover:bg-white/25'
                }`}
              >
                <X size={16} />
              </button>
            </div>
          </div>
        </div>

        {/* Contenido: Login inline o Historia animada */}
        {showInlineAuth ? (
          <div className="relative z-10 flex-1 overflow-y-auto px-6 pb-8 pt-2 flex flex-col justify-center">
            <WrappedInlineAuthStep
              business={business}
              year={storeStats.year}
              guestActionLabel={
                authOriginRef.current === 'guest_slide'
                  ? 'Volver al Wrapped'
                  : 'Continuar sin iniciar sesión'
              }
              onSubStepChange={setInlineAuthSubStep}
              onContinueAsGuest={() => {
                setShowInlineAuth(false)
                setInlineAuthSubStep(false)
              }}
              onAuthSuccess={(loggedClient) => {
                setInlineAuthUser(loggedClient)
                onInlineLoginSuccess?.(loggedClient)
                setShowInlineAuth(false)
                setInlineAuthSubStep(false)
                if (authOriginRef.current === 'initial_gate') {
                  setActiveIndex(0)
                  progressRef.current = 0
                  setProgress(0)
                }
              }}
            />
          </div>
        ) : (
        <div
          onClick={handleTapZoneClick}
          className="relative z-10 flex-1 px-6 pb-8 pt-2 flex flex-col justify-center cursor-pointer"
        >
          <AnimatePresence mode="wait">
            <motion.div
              key={`${currentSlide}-${activeUser?.id || activeUser?.celular || 'guest'}`}
              initial={{ opacity: 0, y: 18, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -14, scale: 0.98 }}
              transition={{ duration: 0.28, ease: 'easeOut' }}
              className="w-full"
            >
              {currentSlide === 'cover' && (
                <div className="text-center space-y-6">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/15 border border-white/25 text-[11px] font-black uppercase tracking-[0.18em]">
                    <Sparkles size={13} />
                    <span>Wrapped {storeStats.year}</span>
                  </div>

                  <div className="w-24 h-24 rounded-full mx-auto overflow-hidden border-4 border-white/90 shadow-2xl bg-white">
                    {business.image ? (
                      <img
                        src={business.image}
                        alt={business.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[#C11640]">
                        <Store size={36} />
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <h2 className="text-3xl sm:text-4xl font-black tracking-tight leading-tight">
                      {firstName ? `¡Hola, ${firstName}!` : '¡Hola, Fuddi!'}
                    </h2>
                    <p className="text-sm sm:text-base font-medium text-white/90 leading-relaxed max-w-xs mx-auto">
                      Así se vivió {storeStats.year} en{' '}
                      <span className="font-extrabold text-white">{business.name}</span>.
                    </p>
                  </div>

                  {personal && personal.ordersCount > 0 && (
                    <div className="inline-flex flex-wrap items-center justify-center gap-1.5 px-4 py-2 rounded-full bg-white/20 backdrop-blur-sm border border-white/30 text-xs font-extrabold text-white shadow-sm">
                      <span>
                        Tú aportaste {personal.ordersCount.toLocaleString('es-EC')}{' '}
                        {personal.ordersCount === 1 ? 'pedido' : 'pedidos'} este año
                      </span>
                      {personal.fanRank && personal.fanRank <= 10 ? (
                        <span className="text-[#F5C26B]">· Fan #{personal.fanRank}</span>
                      ) : personal.topPercent ? (
                        <span className="text-[#F5C26B]">· Top {personal.topPercent}%</span>
                      ) : null}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3 max-w-xs mx-auto pt-2">
                    <div className="rounded-2xl bg-white/15 backdrop-blur-sm border border-white/20 p-3.5">
                      <p className="text-2xl font-black tabular-nums leading-none">
                        {animatedTotalOrders.toLocaleString('es-EC')}
                      </p>
                      <p className="text-[11px] font-semibold text-white/85 mt-1">
                        pedidos entregados
                      </p>
                    </div>
                    <div className="rounded-2xl bg-white/15 backdrop-blur-sm border border-white/20 p-3.5">
                      <p className="text-2xl font-black tabular-nums leading-none">
                        {storeStats.uniqueClients.toLocaleString('es-EC')}
                      </p>
                      <p className="text-[11px] font-semibold text-white/85 mt-1">
                        clientes felices
                      </p>
                    </div>
                  </div>

                  <p className="text-[11px] font-semibold text-white/75 pt-2">
                    Toca para continuar →
                  </p>
                </div>
              )}

              {currentSlide === 'community_number' && (
                <div className="text-center space-y-6">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E8E1D3] text-[#465945] text-[11px] font-extrabold uppercase tracking-wider shadow-xs">
                    <Flame size={13} className="text-[#D57713]" />
                    <span>Entre todos</span>
                  </div>

                  <div className="space-y-2">
                    <p className="text-base sm:text-lg font-bold text-[#6E655D]">
                      {showSignatureBig ? 'Entre todos nos comimos' : 'Entre todos disfrutamos'}
                    </p>
                    <p className="text-6xl sm:text-7xl font-black tracking-tight text-[#C11640] tabular-nums leading-none">
                      {animatedCommunityNumber.toLocaleString('es-EC')}
                    </p>
                    <p className="text-xl sm:text-2xl font-black tracking-tight text-[#1F1A17] leading-tight px-2">
                      {showSignatureBig
                        ? `${storeStats.signaturePiece!.label} este año`
                        : `platos en ${business.name} este año`}
                    </p>
                  </div>

                  {showSignatureBig && storeStats.otherPieces.length > 0 && (
                    <div className="space-y-2.5 pt-2">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#6E655D]">
                        Y además se fueron
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {storeStats.otherPieces.map((piece) => (
                          <span
                            key={piece.label}
                            className="px-3.5 py-2 rounded-full bg-white border border-[#E8E1D3] text-xs font-extrabold text-[#1F1A17] shadow-xs tabular-nums"
                          >
                            +{piece.count.toLocaleString('es-EC')} {piece.label}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {!showSignatureBig && storeStats.topProduct && (
                    <div className="bg-white rounded-3xl p-4 border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] max-w-xs mx-auto">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                        Favorito de la casa
                      </p>
                      <p className="text-base font-black text-[#1F1A17] mt-1">
                        {storeStats.topProduct.name}
                      </p>
                    </div>
                  )}

                  {personal && personal.ordersCount > 0 && (
                    <div className="bg-white rounded-3xl p-4 border border-[#E8E1D3] shadow-[0_6px_22px_rgba(38,30,22,0.06)] max-w-xs mx-auto flex flex-col items-center gap-1.5">
                      <p className="text-xs sm:text-sm font-extrabold text-[#1F1A17] leading-snug">
                        {personal.signatureUnits > 0 && personal.signatureLabel
                          ? `¡Y tú solo(a) te comiste ${personal.signatureUnits.toLocaleString(
                              'es-EC'
                            )} ${personal.signatureLabel}!`
                          : `¡Y ${personal.ordersCount.toLocaleString('es-EC')} de esos ${
                              personal.ordersCount === 1 ? 'pedido fue tuyo' : 'pedidos fueron tuyos'
                            }!`}
                      </p>
                      {personal.communitySharePercent !== null && (
                        <span className="px-2.5 py-0.5 rounded-full bg-[#465945] text-white text-[10px] font-black tabular-nums">
                          {personal.communitySharePercent.toLocaleString('es-EC')}% del total
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {currentSlide === 'top_item' && (
                <div className="text-center space-y-5">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/15 border border-white/25 text-[#F5C26B] text-[11px] font-black uppercase tracking-wider">
                    <Trophy size={13} />
                    <span>{storeStats.topCombo ? 'Combo #1' : 'Plato #1'}</span>
                  </div>

                  <p className="text-lg sm:text-xl font-bold text-white/90 leading-snug">
                    {storeStats.topCombo
                      ? 'El combo más vendido fue'
                      : `El favorito indiscutible de ${storeStats.year}`}
                  </p>

                  {(() => {
                    const featured = storeStats.topCombo || storeStats.topProduct
                    if (!featured) return null
                    return (
                      <div className="bg-white rounded-3xl p-4 text-[#1F1A17] shadow-2xl max-w-xs mx-auto space-y-3">
                        <div className="aspect-[4/3] w-full rounded-2xl overflow-hidden bg-[#F9F5E9] border border-[#E8E1D3]">
                          {featured.image ? (
                            <img
                              src={featured.image}
                              alt={featured.name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-[#465945]">
                              <Store size={36} />
                            </div>
                          )}
                        </div>
                        <div>
                          <p className="text-base sm:text-lg font-black tracking-tight leading-snug text-[#1F1A17]">
                            {featured.name}
                          </p>
                          <p className="text-xs font-extrabold text-[#C11640] mt-1 tabular-nums">
                            Pedido {featured.count.toLocaleString('es-EC')}{' '}
                            {featured.count === 1 ? 'vez' : 'veces'} este año
                          </p>
                        </div>
                      </div>
                    )
                  })()}

                  {storeStats.topCombo &&
                    storeStats.topProduct &&
                    storeStats.topProduct.name.toLowerCase() !==
                      storeStats.topCombo.name.toLowerCase() && (
                      <p className="text-xs font-medium text-white/85 px-4">
                        Y el producto estrella fue{' '}
                        <span className="font-extrabold text-[#F5C26B]">
                          {storeStats.topProduct.name}
                        </span>
                      </p>
                    )}

                  {!storeStats.topCombo && storeStats.topProducts.length > 1 && (
                    <div className="space-y-2 max-w-xs mx-auto pt-1">
                      {storeStats.topProducts.slice(1, 3).map((prod, idx) => (
                        <div
                          key={prod.name}
                          className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-white/12 border border-white/15 text-xs"
                        >
                          <span className="font-bold truncate">
                            #{idx + 2} {prod.name}
                          </span>
                          <span className="font-black text-[#F5C26B] tabular-nums flex-shrink-0">
                            {prod.count}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {personal?.favoriteItem && (() => {
                    const featured = storeStats.topCombo || storeStats.topProduct
                    const matchesStoreTop = Boolean(
                      featured &&
                        featured.name.trim().toLowerCase() ===
                          personal.favoriteItem.name.trim().toLowerCase()
                    )
                    return (
                      <div className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/15 border border-white/25 text-xs font-extrabold text-white max-w-xs">
                        <Heart size={13} className="text-[#F5C26B] fill-[#F5C26B] flex-shrink-0" />
                        <span className="truncate">
                          {matchesStoreTop
                            ? '¡También fue tu favorito #1!'
                            : `Tu favorito personal: ${personal.favoriteItem.name}`}
                        </span>
                      </div>
                    )
                  })()}
                </div>
              )}

              {currentSlide === 'rhythm' && (
                <div className="text-center space-y-5">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/20 border border-white/25 text-white text-[11px] font-black uppercase tracking-wider">
                    <Calendar size={13} />
                    <span>Nuestro ritmo</span>
                  </div>

                  <h3 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight">
                    Así se antojó la comunidad en {storeStats.year}
                  </h3>

                  <div className="space-y-3 max-w-xs mx-auto text-left">
                    {storeStats.busiestMonth && (
                      <div className="bg-white/15 backdrop-blur-sm border border-white/20 rounded-2xl p-4 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-white/80">
                            Mes más antojado
                          </p>
                          <p className="text-xl font-black text-white mt-0.5">
                            {storeStats.busiestMonth.label}
                          </p>
                        </div>
                        <span className="px-3 py-1 rounded-full bg-white text-[#C96C0F] text-xs font-black tabular-nums">
                          {storeStats.busiestMonth.orders} pedidos
                        </span>
                      </div>
                    )}

                    {storeStats.busiestDay && (
                      <div className="bg-white/15 backdrop-blur-sm border border-white/20 rounded-2xl p-4 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-white/80">
                            Día favorito
                          </p>
                          <p className="text-xl font-black text-white mt-0.5">
                            {storeStats.busiestDay.label}
                          </p>
                        </div>
                        <Calendar size={22} className="text-white/85 flex-shrink-0" />
                      </div>
                    )}

                    {storeStats.peakHourLabel && (
                      <div className="bg-white/15 backdrop-blur-sm border border-white/20 rounded-2xl p-4 flex items-center justify-between gap-3">
                        <div>
                          <p className="text-[10px] font-bold uppercase tracking-wider text-white/80">
                            Hora pico de pedidos
                          </p>
                          <p className="text-lg font-black text-white mt-0.5 tabular-nums">
                            {storeStats.peakHourLabel}
                          </p>
                        </div>
                        <Clock size={22} className="text-white/85 flex-shrink-0" />
                      </div>
                    )}
                  </div>

                  {storeStats.freebiesCount > 0 && (
                    <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-white text-[#1F1A17] text-xs font-black shadow-lg tabular-nums">
                      <Gift size={15} className="text-[#C11640]" />
                      <span>
                        Regalamos {storeStats.freebiesCount.toLocaleString('es-EC')} premios gratis
                      </span>
                    </div>
                  )}
                </div>
              )}

              {currentSlide === 'personal_summary' && personal && (
                <div className="text-center space-y-5">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#C11640] text-white text-[11px] font-black uppercase tracking-wider shadow-md">
                    <Heart size={13} className="fill-white" />
                    <span>Tu resumen</span>
                  </div>

                  <div className="space-y-1.5">
                    <p className="text-base sm:text-lg font-bold text-white/85">
                      {firstName
                        ? `${firstName}, tú fuiste parte de esto`
                        : 'Tú fuiste parte de esto'}
                    </p>
                    <p className="text-6xl sm:text-7xl font-black tracking-tight text-white tabular-nums leading-none">
                      {animatedPersonalOrders.toLocaleString('es-EC')}
                    </p>
                    <p className="text-xl font-black text-[#F5C26B]">
                      {personal.ordersCount === 1 ? 'pedido este año' : 'pedidos este año'}
                    </p>
                    {personal.totalItems > 0 && (
                      <p className="text-xs font-semibold text-white/75 tabular-nums">
                        {personal.totalItems.toLocaleString('es-EC')}{' '}
                        {personal.totalItems === 1 ? 'plato disfrutado' : 'platos disfrutados'}
                      </p>
                    )}
                  </div>

                  {personal.fanRank && personal.fanRank <= 10 ? (
                    <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#465945] text-white text-xs font-extrabold border border-white/15 shadow-lg">
                      <Award size={15} className="text-[#F5C26B]" />
                      <span>
                        Fan oficial #{personal.fanRank} de {business.name}
                      </span>
                    </div>
                  ) : personal.topPercent ? (
                    <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#465945] text-white text-xs font-extrabold border border-white/15 shadow-lg">
                      <Award size={15} className="text-[#F5C26B]" />
                      <span>
                        Top {personal.topPercent}% de clientes de {business.name}
                      </span>
                    </div>
                  ) : null}

                  {personal.signatureUnits > 0 && personal.signatureLabel && (
                    <div className="bg-white/10 backdrop-blur-sm border border-white/15 rounded-3xl p-4 max-w-xs mx-auto space-y-2">
                      <p className="text-xs font-medium text-white/80">
                        Tú solo(a) te comiste
                      </p>
                      <p className="text-2xl font-black text-white leading-tight tabular-nums">
                        {animatedPersonalSignature.toLocaleString('es-EC')}{' '}
                        {personal.signatureLabel}
                      </p>
                      {personal.otherPieces && personal.otherPieces.length > 0 && (
                        <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
                          {personal.otherPieces.map((piece) => (
                            <span
                              key={piece.label}
                              className="px-2.5 py-1 rounded-full bg-white/12 border border-white/15 text-[10px] font-extrabold text-white/95 tabular-nums"
                            >
                              +{piece.count.toLocaleString('es-EC')} {piece.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {personal.freebiesEarned > 0 && (
                    <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#D57713] text-white text-xs font-extrabold shadow-md tabular-nums">
                      <Gift size={14} />
                      <span>
                        Ganaste {personal.freebiesEarned.toLocaleString('es-EC')}{' '}
                        {personal.freebiesEarned === 1 ? 'premio gratis' : 'premios gratis'}
                      </span>
                    </div>
                  )}

                  {personal.firstOrderDateLabel && (
                    <p className="text-[11px] font-medium text-white/70">
                      Tu primer antojo del año: {personal.firstOrderDateLabel}
                    </p>
                  )}
                </div>
              )}

              {currentSlide === 'personal_favorite' && personal && (
                <div className="text-center space-y-4">
                  <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white border border-[#E8E1D3] text-[#C11640] text-[11px] font-black uppercase tracking-wider shadow-xs">
                    <Sparkles size={13} />
                    <span>Tu ADN Foodie</span>
                  </div>

                  {personal.favoriteItem && (
                    <div className="bg-white rounded-3xl p-4 border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.06)] max-w-xs mx-auto space-y-3">
                      <div className="aspect-[4/3] w-full rounded-2xl overflow-hidden bg-[#F2ECE0]">
                        {personal.favoriteItem.image ? (
                          <img
                            src={personal.favoriteItem.image}
                            alt={personal.favoriteItem.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[#6E655D]">
                            <Store size={32} />
                          </div>
                        )}
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#6E655D]">
                          Tu infaltable de {storeStats.year}
                        </p>
                        <p className="text-base font-black text-[#1F1A17] leading-snug mt-0.5">
                          {personal.favoriteItem.name}
                        </p>
                        <p className="text-xs font-extrabold text-[#465945] mt-1 tabular-nums">
                          Lo pediste {personal.favoriteItem.count}{' '}
                          {personal.favoriteItem.count === 1 ? 'vez' : 'veces'}
                        </p>
                      </div>
                    </div>
                  )}

                  {personal.topItems && personal.topItems.length > 1 && (
                    <div className="space-y-1.5 max-w-xs mx-auto">
                      {personal.topItems.slice(1, 3).map((item, idx) => (
                        <div
                          key={`${item.name}-${idx}`}
                          className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl bg-white border border-[#E8E1D3] text-xs shadow-xs"
                        >
                          <span className="font-extrabold text-[#1F1A17] truncate">
                            #{idx + 2} {item.name}
                          </span>
                          <span className="font-black text-[#C11640] tabular-nums flex-shrink-0">
                            {item.count} {item.count === 1 ? 'vez' : 'veces'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {personal.foodiePersona && (
                    <div className="bg-white rounded-3xl p-4 border border-[#E8E1D3] shadow-[0_4px_20px_rgba(38,30,22,0.05)] max-w-xs mx-auto space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#D57713]">
                        Tu personalidad · {personal.foodiePersona.badge}
                      </p>
                      <p className="text-lg font-black text-[#1F1A17] leading-tight">
                        {personal.foodiePersona.title}
                      </p>
                      <p className="text-xs font-medium text-[#6E655D]">
                        {personal.foodiePersona.subtitle}
                      </p>
                      {(personal.favoriteDay || personal.busiestMonth || personal.totalItems > 0) && (
                        <div className="flex flex-wrap items-center justify-center gap-1.5 pt-2">
                          {personal.favoriteDay && (
                            <span className="px-2.5 py-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[10px] font-bold text-[#1F1A17]">
                              Día: {personal.favoriteDay}
                            </span>
                          )}
                          {personal.busiestMonth && (
                            <span className="px-2.5 py-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[10px] font-bold text-[#1F1A17]">
                              Mes top: {personal.busiestMonth}
                            </span>
                          )}
                          {personal.totalItems > 0 && (
                            <span className="px-2.5 py-1 rounded-full bg-[#F9F5E9] border border-[#E8E1D3] text-[10px] font-bold text-[#1F1A17] tabular-nums">
                              {personal.totalItems} {personal.totalItems === 1 ? 'plato' : 'platos'}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {currentSlide === 'guest_cta' && (
                <div className="text-center space-y-5">
                  <div className="w-16 h-16 rounded-3xl bg-white border border-[#E8E1D3] text-[#C11640] flex items-center justify-center mx-auto shadow-sm">
                    <Sparkles size={28} strokeWidth={2.2} />
                  </div>
                  <div className="space-y-2 max-w-xs mx-auto">
                    <h3 className="text-2xl font-black tracking-tight leading-tight text-[#1F1A17]">
                      ¿Y tú, cuánto disfrutaste en {business.name}?
                    </h3>
                    <p className="text-sm font-medium text-[#6E655D] leading-relaxed">
                      Inicia sesión con tu número de WhatsApp y descubre tus pedidos, tu plato
                      favorito y tu lugar entre los fans.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      loginClickedRef.current = true
                      sendTrackNow(false, false)
                      authOriginRef.current = 'guest_slide'
                      setShowInlineAuth(true)
                    }}
                    className="w-full max-w-xs mx-auto py-3.5 px-6 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold text-sm shadow-[0_8px_20px_rgba(193,22,64,0.25)] transition-all active:scale-[0.98]"
                  >
                    Iniciar sesión para ver mis datos
                  </button>
                </div>
              )}

              {currentSlide === 'empty_personal' && (
                <div className="text-center space-y-5">
                  {personalLoading ? (
                    <div className="py-10 space-y-3">
                      <Loader2 size={32} className="animate-spin text-[#C11640] mx-auto" />
                      <p className="text-sm font-bold text-[#6E655D]">
                        Calculando tu Wrapped en {business.name}...
                      </p>
                    </div>
                  ) : personalError ? (
                    <>
                      <div className="w-16 h-16 rounded-3xl bg-white border border-[#E8E1D3] text-[#C11640] flex items-center justify-center mx-auto shadow-sm">
                        <Sparkles size={28} />
                      </div>
                      <div className="space-y-2 max-w-xs mx-auto">
                        <h3 className="text-2xl font-black tracking-tight leading-tight text-[#1F1A17]">
                          ¡Ups! No pudimos leer tu resumen
                        </h3>
                        <p className="text-sm font-medium text-[#6E655D] leading-relaxed">
                          No pudimos cargar tus datos personales en este momento. Intenta de nuevo en
                          un segundo.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          lastFetchedUserKeyRef.current = null
                          setPersonalError(false)
                          setRetryNonce((prev) => prev + 1)
                        }}
                        className="w-full max-w-xs mx-auto py-3.5 px-6 rounded-full bg-[#C11640] hover:bg-[#A31135] text-white font-extrabold text-sm shadow-[0_8px_20px_rgba(193,22,64,0.25)] transition-all active:scale-[0.98]"
                      >
                        Reintentar
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="w-16 h-16 rounded-3xl bg-white border border-[#E8E1D3] text-[#D57713] flex items-center justify-center mx-auto shadow-sm">
                        <Gift size={28} />
                      </div>
                      <div className="space-y-2 max-w-xs mx-auto">
                        <h3 className="text-2xl font-black tracking-tight leading-tight text-[#1F1A17]">
                          {firstName
                            ? `¡${firstName}, todavía estás a tiempo!`
                            : '¡Todavía estás a tiempo!'}
                        </h3>
                        <p className="text-sm font-medium text-[#6E655D] leading-relaxed">
                          Aún no tienes pedidos entregados en {business.name} este año.
                          {storeStats.topProduct
                            ? ` ¿Qué tal estrenarte con ${storeStats.topProduct.name}?`
                            : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onClose()
                        }}
                        className="w-full max-w-xs mx-auto py-3.5 px-6 rounded-full bg-[#465945] hover:bg-[#374736] text-white font-extrabold text-sm shadow-md transition-all active:scale-[0.98]"
                      >
                        Ver el menú
                      </button>
                    </>
                  )}
                </div>
              )}

              {currentSlide === 'poster' && (
                <div className="space-y-5">
                  <div className="bg-[#F9F5E9] text-[#1F1A17] rounded-3xl p-5 shadow-2xl space-y-4 max-w-xs mx-auto border border-white/40">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-2xl overflow-hidden bg-white border border-[#E8E1D3] flex-shrink-0">
                        {business.image ? (
                          <img
                            src={business.image}
                            alt={business.name}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[#C11640]">
                            <Store size={18} />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] font-black uppercase tracking-wider text-[#C11640]">
                          Wrapped {storeStats.year}
                        </p>
                        <p className="text-base font-black tracking-tight leading-tight truncate">
                          {business.name}
                        </p>
                      </div>
                    </div>

                    <div className="rounded-2xl bg-white border border-[#E8E1D3] p-4 text-center">
                      {personal && personal.ordersCount > 0 ? (
                        <>
                          <p className="text-[11px] font-semibold text-[#6E655D]">
                            {firstName ? `${firstName}, este año hiciste` : 'Este año hiciste'}
                          </p>
                          <p className="text-4xl font-black text-[#C11640] tabular-nums mt-0.5 leading-none">
                            {personal.ordersCount}
                          </p>
                          <p className="text-xs font-extrabold text-[#1F1A17] mt-1">
                            {personal.ordersCount === 1 ? 'pedido' : 'pedidos'} en {business.name}
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="text-[11px] font-semibold text-[#6E655D]">
                            Entre todos nos comimos
                          </p>
                          <p className="text-4xl font-black text-[#C11640] tabular-nums mt-0.5 leading-none">
                            {communityHeroNumber.toLocaleString('es-EC')}
                          </p>
                          <p className="text-xs font-extrabold text-[#1F1A17] mt-1">
                            {showSignatureBig
                              ? storeStats.signaturePiece!.label
                              : 'platos este año'}
                          </p>
                        </>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-left">
                      <div className="rounded-2xl bg-white border border-[#E8E1D3] p-3">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-[#6E655D]">
                          {personal && personal.ordersCount > 0
                            ? 'Tu favorito #1'
                            : storeStats.topCombo
                            ? 'Combo #1'
                            : 'Favorito #1'}
                        </p>
                        <p className="text-xs font-black text-[#1F1A17] mt-0.5 line-clamp-2 leading-snug">
                          {personal && personal.ordersCount > 0
                            ? personal.favoriteItem?.name ||
                              storeStats.topCombo?.name ||
                              storeStats.topProduct?.name ||
                              '—'
                            : storeStats.topCombo?.name || storeStats.topProduct?.name || '—'}
                        </p>
                      </div>
                      <div className="rounded-2xl bg-white border border-[#E8E1D3] p-3">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-[#6E655D]">
                          {personal && personal.ordersCount > 0
                            ? personal.signatureUnits > 0 && personal.signatureLabel
                              ? `Tus ${personal.signatureLabel}`
                              : 'Tus platos'
                            : 'Mes récord'}
                        </p>
                        <p className="text-xs font-black text-[#1F1A17] mt-0.5 line-clamp-2 leading-snug tabular-nums">
                          {personal && personal.ordersCount > 0
                            ? personal.signatureUnits > 0
                              ? `${personal.signatureUnits.toLocaleString('es-EC')} unidades`
                              : `${personal.totalItems.toLocaleString('es-EC')} platos`
                            : storeStats.busiestMonth?.label || '—'}
                        </p>
                      </div>
                    </div>

                    {personal && personal.ordersCount > 0 && personal.foodiePersona && (
                      <div className="rounded-2xl bg-white border border-[#E8E1D3] px-3 py-2 text-center">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-[#D57713]">
                          Tu perfil
                        </p>
                        <p className="text-xs font-black text-[#1F1A17] leading-snug">
                          {personal.foodiePersona.title}
                        </p>
                      </div>
                    )}

                    <p className="text-center text-[11px] font-bold text-[#6E655D]">
                      fuddi.shop/{storeStats.businessUsername}
                    </p>
                  </div>

                  <div className="space-y-2.5 max-w-xs mx-auto">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleShare()
                      }}
                      className="w-full py-3.5 px-6 rounded-full bg-white text-[#C11640] hover:bg-[#F9F5E9] font-extrabold text-sm shadow-lg transition-all active:scale-[0.98] flex items-center justify-center gap-2"
                    >
                      <Share2 size={16} strokeWidth={2.4} />
                      <span>Compartir</span>
                    </button>
                    <button
                      type="button"
                      disabled={savingPoster}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDownloadPoster()
                      }}
                      className="w-full py-3 px-6 rounded-full bg-white/15 hover:bg-white/25 text-white border border-white/25 font-bold text-sm transition-all active:scale-[0.98] flex items-center justify-center gap-2 disabled:opacity-60"
                    >
                      {savingPoster ? (
                        <>
                          <Loader2 size={15} className="animate-spin" />
                          <span>Generando imagen...</span>
                        </>
                      ) : (
                        <>
                          <Download size={16} />
                          <span>Guardar para Stories</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
        )}
      </div>
    </div>
  )
}

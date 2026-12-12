'use client'

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter, useSearchParams } from 'next/navigation'
import { onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth'
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore'
import { auth, db, googleProvider } from '@/lib/firebase'
import { getAllBusinesses, normalizeWhatsAppConversationPhone } from '@/lib/database'
import { isConversationAiPaused } from '@/lib/ai-pause'
import { WhatsAppBaileysModal, type BaileysStatus } from '@/components/WhatsAppBaileysModal'
import { AdminAiAgentPanel } from '@/components/AdminAiAgentPanel'
import {
  WhatsAppChatPreorderView,
  type PreorderTabKey,
  type ResolvedWhatsAppClientProfile,
} from '@/components/WhatsAppChatPreorderView'
import type {
  PendingWhatsAppConversation,
  ExcludedWhatsAppContact,
} from '@/components/WhatsAppPendingModal'

const WhatsAppPendingModal = dynamic(() => import('@/components/WhatsAppPendingModal'), { ssr: false })

/** ID lógico de la sesión Baileys del Administrador */
const ADMIN_WHATSAPP_ID = '__fuddi_admin__'
/** Documento de Firestore del buzón del WhatsApp Administrador */
const ADMIN_INBOX_ID = 'fuddi_admin'

function phoneLast9(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '')
  return digits.length >= 9 ? digits.slice(-9) : ''
}

function isPhoneLikeName(raw?: string | null): boolean {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return true
  const lower = trimmed.toLowerCase()
  if (lower === 'whatsapp' || /^cliente\s*\([^)]+\)$/i.test(trimmed)) return true
  return /^[\d\s+\-().]+$/.test(trimmed)
}

type PanelTab = 'messages' | 'iris'

type ActiveChat = {
  docId: string
  conversation: PendingWhatsAppConversation
  initialTab?: PreorderTabKey
  resolvedProfile?: ResolvedWhatsAppClientProfile
  activeOrder?: any
}

type AccessState = 'checking' | 'signed-out' | 'granting' | 'granted' | 'denied'

function mapConversation(id: string, data: Record<string, any>): PendingWhatsAppConversation {
  const timestampMillis = typeof data.timestampMillis === 'number' ? data.timestampMillis : Date.now()
  const closedAtMillis = typeof data.closedAtMillis === 'number' ? data.closedAtMillis : null
  let status: 'pending' | 'confirmed' | 'closed' =
    data.status === 'confirmed' || data.status === 'closed' ? data.status : 'pending'
  let reopenedAtMillis = typeof data.reopenedAtMillis === 'number' ? data.reopenedAtMillis : null
  if (status === 'closed' && closedAtMillis && timestampMillis > closedAtMillis + 1000) {
    status = 'pending'
    reopenedAtMillis = timestampMillis
  }
  const rawClientId = data.fuddiClientId
  const fuddiClientId =
    typeof rawClientId === 'string'
      ? rawClientId.trim()
      : typeof rawClientId?.id === 'string'
        ? rawClientId.id.trim()
        : ''

  return {
    docId: id,
    id: data.id || id,
    channel: 'whatsapp',
    instagramSenderId: '',
    instagramUsername: null,
    phone: data.phone || '',
    rawPhone: data.rawPhone || '',
    displayName: data.displayName || '',
    effectiveName: data.effectiveName || '',
    fuddiClientName: data.fuddiClientName || '',
    fuddiClientId,
    fuddiClientEmail: data.fuddiClientEmail || '',
    fuddiClientNotes: data.fuddiClientNotes || '',
    isRegisteredClient: Boolean(data.isRegisteredClient),
    lastMessage: data.lastMessage || '',
    recentMessages: Array.isArray(data.recentMessages) ? data.recentMessages : [],
    sentReplies: Array.isArray(data.sentReplies) ? data.sentReplies : [],
    chatHistory: Array.isArray(data.chatHistory) ? data.chatHistory : [],
    canReplyDirectly: Boolean(data.canReplyDirectly),
    pendingReply: data.pendingReply && typeof data.pendingReply === 'object' ? data.pendingReply : null,
    detectedLocationLink: data.detectedLocationLink || null,
    timestampMillis,
    unreadCount: typeof data.unreadCount === 'number' ? data.unreadCount : 1,
    status,
    confirmedOrderId: data.confirmedOrderId || '',
    confirmedOrderSource: data.confirmedOrderSource || '',
    confirmedOrderTotal: typeof data.confirmedOrderTotal === 'number' ? data.confirmedOrderTotal : null,
    confirmedOrderSummary: data.confirmedOrderSummary || '',
    confirmedAtMillis: typeof data.confirmedAtMillis === 'number' ? data.confirmedAtMillis : null,
    closedAtMillis: status === 'closed' ? closedAtMillis : null,
    resolvedAtMillis: typeof data.resolvedAtMillis === 'number' ? data.resolvedAtMillis : null,
    reopenedAtMillis,
    preorderState: null,
    labels: Array.isArray(data.labels)
      ? data.labels.filter((l: any) => typeof l === 'string' && l.trim()).map((l: string) => l.trim())
      : [],
    aiPaused: isConversationAiPaused(data),
    aiPausedAtMillis: typeof data.aiPausedAtMillis === 'number' ? data.aiPausedAtMillis : null,
    aiPausedUntilMillis: typeof data.aiPausedUntilMillis === 'number' ? data.aiPausedUntilMillis : null,
    aiPausedBy: typeof data.aiPausedBy === 'string' ? data.aiPausedBy : null,
  } as PendingWhatsAppConversation
}

export default function AdminMessagesPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center py-32">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-gray-900"></div>
        </div>
      }
    >
      <AdminWhatsAppHubContent />
    </Suspense>
  )
}

function AdminWhatsAppHubContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const initialTab: PanelTab = searchParams?.get('tab') === 'iris' ? 'iris' : 'messages'

  const [panelTab, setPanelTab] = useState<PanelTab>(initialTab)
  const [user, setUser] = useState<User | null>(null)
  const [access, setAccess] = useState<AccessState>('checking')
  const [accessError, setAccessError] = useState('')
  const [conversations, setConversations] = useState<PendingWhatsAppConversation[]>([])
  const [excludedContacts, setExcludedContacts] = useState<ExcludedWhatsAppContact[]>([])
  const [storeNamesByPhone, setStoreNamesByPhone] = useState<Map<string, string[]>>(new Map())
  const [activeChat, setActiveChat] = useState<ActiveChat | null>(null)
  const [showWaModal, setShowWaModal] = useState(false)
  const [showSettingsMenu, setShowSettingsMenu] = useState(false)
  const [waStatus, setWaStatus] = useState<BaileysStatus>('disconnected')
  const [waPhone, setWaPhone] = useState<string | null>(null)
  const settingsMenuRef = useRef<HTMLDivElement>(null)
  const revivedIdsRef = useRef<Set<string>>(new Set())

  // Sincronizar pestaña si cambia ?tab=... en la URL
  useEffect(() => {
    const t = searchParams?.get('tab')
    if (t === 'iris') setPanelTab('iris')
    else if (t === 'messages') setPanelTab('messages')
  }, [searchParams])

  useEffect(() => {
    if (!showSettingsMenu) return

    const handlePointerDown = (event: MouseEvent) => {
      if (!settingsMenuRef.current?.contains(event.target as Node)) {
        setShowSettingsMenu(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowSettingsMenu(false)
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [showSettingsMenu])

  const handleSelectTab = (next: PanelTab) => {
    setPanelTab(next)
    setShowSettingsMenu(false)
    router.replace(next === 'iris' ? '/admin/messages?tab=iris' : '/admin/messages', { scroll: false })
  }

  // 1. Sesión de Google (necesaria para las reglas de Firestore del buzón)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u)
      if (!u) setAccess('signed-out')
    })
    return () => unsub()
  }, [])

  // 2. Conceder acceso al buzón fuddi_admin para el email autenticado
  useEffect(() => {
    if (!user) return
    let cancelled = false
    setAccess('granting')
    setAccessError('')
    ;(async () => {
      try {
        const idToken = await user.getIdToken()
        const res = await fetch('/api/admin/messages-access', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
        })
        const data = await res.json().catch(() => ({}))
        if (cancelled) return
        if (!res.ok) {
          setAccessError(data?.error || 'No se pudo habilitar el acceso')
          setAccess('denied')
          return
        }
        setAccess('granted')
      } catch (err: any) {
        if (cancelled) return
        setAccessError(err?.message || 'Error de red')
        setAccess('denied')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [user])

  // 3. Estado en vivo del WhatsApp Administrador
  useEffect(() => {
    if (access !== 'granted') return
    let cancelled = false

    fetch(`/api/whatsapp/bridge?businessId=${encodeURIComponent(ADMIN_WHATSAPP_ID)}`, {
      headers: { 'x-fuddi-admin': 'authenticated' },
      cache: 'no-store',
    })
      .then((res) => res.json().catch(() => null))
      .then((data) => {
        if (cancelled || !data || !data.status) return
        const status: BaileysStatus =
          data.status === 'connected' || data.status === 'qr' || data.status === 'connecting'
            ? data.status
            : 'disconnected'
        setWaStatus(status)
        setWaPhone(data.connectedPhone || null)
      })
      .catch(() => {})

    const unsub = onSnapshot(
      doc(db, 'businesses', ADMIN_INBOX_ID, 'whatsappConnection', 'status'),
      (snap) => {
        if (!snap.exists()) return
        const data = snap.data() || {}
        const status: BaileysStatus =
          data.status === 'connected' || data.status === 'qr' || data.status === 'connecting'
            ? data.status
            : 'disconnected'
        setWaStatus(status)
        setWaPhone(data.connectedPhone || null)
      },
      () => {}
    )
    return () => {
      cancelled = true
      unsub()
    }
  }, [access])

  // 4. Conversaciones en tiempo real
  useEffect(() => {
    if (access !== 'granted') return
    const q = query(
      collection(db, 'businesses', ADMIN_INBOX_ID, 'whatsappPending'),
      orderBy('timestampMillis', 'desc'),
      limit(100)
    )
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => mapConversation(d.id, d.data() || {}))
        setConversations(list)
        if (snap.metadata.fromCache) return
        snap.docs.forEach((d) => {
          const data = d.data() || {}
          const ts = typeof data.timestampMillis === 'number' ? data.timestampMillis : 0
          const closedAt = typeof data.closedAtMillis === 'number' ? data.closedAtMillis : 0
          if (data.status !== 'closed' || !closedAt || ts <= closedAt + 1000) return
          if (revivedIdsRef.current.has(d.id)) return
          revivedIdsRef.current.add(d.id)
          updateDoc(d.ref, {
            status: 'pending',
            reopenedAtMillis: ts,
            closedAtMillis: null,
            resolvedAtMillis: null,
          })
            .catch(() => {})
            .finally(() => revivedIdsRef.current.delete(d.id))
        })
      },
      (err) => console.error('Error escuchando buzón admin:', err)
    )
    return () => unsub()
  }, [access])

  // 5. Contactos excluidos
  useEffect(() => {
    if (access !== 'granted') return
    const q = query(
      collection(db, 'businesses', ADMIN_INBOX_ID, 'whatsappExcluded'),
      orderBy('excludedAtMillis', 'desc')
    )
    const unsub = onSnapshot(
      q,
      (snap) => {
        setExcludedContacts(
          snap.docs.map((d) => {
            const data = d.data() || {}
            return {
              docId: d.id,
              id: data.id || d.id,
              channel: 'whatsapp',
              instagramSenderId: '',
              instagramUsername: null,
              phone: data.phone || '',
              displayName: data.displayName || '',
              excludedAtMillis: typeof data.excludedAtMillis === 'number' ? data.excludedAtMillis : Date.now(),
            } as ExcludedWhatsAppContact
          })
        )
      },
      (err) => console.error('Error escuchando excluidos admin:', err)
    )
    return () => unsub()
  }, [access])

  // 6. Índice de teléfonos de tiendas para identificar automáticamente cada chat como tienda
  useEffect(() => {
    if (access !== 'granted') return
    let cancelled = false
    getAllBusinesses()
      .then((businesses) => {
        if (cancelled) return
        const map = new Map<string, string[]>()
        for (const biz of businesses) {
          const name = String(biz?.name || '').trim()
          if (!name) continue
          const rawPhones: string[] = []
          const notifPhones = (biz as any)?.whatsappNotificationPhones
          if (Array.isArray(notifPhones)) {
            for (const p of notifPhones) {
              if (typeof p === 'string' && p.trim()) rawPhones.push(p.trim())
            }
          }
          if (typeof (biz as any)?.whatsapp === 'string' && (biz as any).whatsapp.trim()) {
            rawPhones.push((biz as any).whatsapp.trim())
          }
          if (typeof biz.phone === 'string' && biz.phone.trim()) {
            rawPhones.push(biz.phone.trim())
          }
          for (const raw of rawPhones) {
            const key = phoneLast9(raw)
            if (!key) continue
            const existing = map.get(key) || []
            if (!existing.includes(name)) {
              map.set(key, [...existing, name])
            }
          }
        }
        setStoreNamesByPhone(map)
      })
      .catch((err) => console.warn('No se pudo cargar índice de tiendas:', err))
    return () => {
      cancelled = true
    }
  }, [access])

  const convRef = (docId: string) => doc(db, 'businesses', ADMIN_INBOX_ID, 'whatsappPending', docId)

  const handleClose = useCallback(async (docId: string) => {
    if (!docId) return
    const now = Date.now()
    await updateDoc(convRef(docId), {
      status: 'closed',
      closedAtMillis: now,
      resolvedAtMillis: now,
      unreadCount: 0,
      preorderState: null,
    }).catch((err) => console.error('Error archivando conversación:', err))
  }, [])

  const handleReopen = useCallback(async (docId: string) => {
    if (!docId) return
    await updateDoc(convRef(docId), {
      status: 'pending',
      reopenedAtMillis: Date.now(),
      closedAtMillis: null,
      resolvedAtMillis: null,
    }).catch((err) => console.error('Error reabriendo conversación:', err))
  }, [])

  const handleRemove = useCallback(async (docId: string) => {
    if (!docId) return
    await deleteDoc(convRef(docId)).catch((err) => console.error('Error eliminando conversación:', err))
  }, [])

  const handleExclude = useCallback(async (conv: PendingWhatsAppConversation) => {
    if (!conv) return
    try {
      const normPhone = normalizeWhatsAppConversationPhone(conv.phone || conv.rawPhone)
      const excludedId = normPhone.length >= 9 ? `phone:${normPhone}` : conv.id
      const docId = excludedId.replace(/[^a-zA-Z0-9_:-]/g, '_')
      await setDoc(doc(db, 'businesses', ADMIN_INBOX_ID, 'whatsappExcluded', docId), {
        id: excludedId,
        phone: normPhone || conv.phone || '',
        displayName: conv.effectiveName || conv.fuddiClientName || conv.displayName || '',
        excludedAtMillis: Date.now(),
      })
      if (conv.docId) await deleteDoc(convRef(conv.docId))
      setActiveChat((prev) => (prev?.docId === conv.docId ? null : prev))
    } catch (err) {
      console.error('Error excluyendo contacto:', err)
    }
  }, [])

  const handleUnexclude = useCallback(async (docId: string) => {
    if (!docId) return
    await deleteDoc(doc(db, 'businesses', ADMIN_INBOX_ID, 'whatsappExcluded', docId)).catch((err) =>
      console.error('Error quitando exclusión:', err)
    )
  }, [])

  const handleClearAll = useCallback(async () => {
    const pending = conversations.filter((c) => (c.status || 'pending') === 'pending')
    if (pending.length === 0) return
    const now = Date.now()
    await Promise.all(
      pending.map((c) =>
        updateDoc(convRef(c.docId), {
          status: 'closed',
          closedAtMillis: now,
          resolvedAtMillis: now,
          unreadCount: 0,
          preorderState: null,
        })
      )
    ).catch((err) => console.error('Error archivando conversaciones:', err))
  }, [conversations])

  const openChat = useCallback(
    (
      conv: PendingWhatsAppConversation,
      initialTab?: PreorderTabKey,
      resolvedProfile?: ResolvedWhatsAppClientProfile,
      activeOrder?: any
    ) => {
      setActiveChat({ docId: conv.docId || conv.id, conversation: conv, initialTab, resolvedProfile, activeOrder })
    },
    []
  )

  const enrichedConversations = useMemo(() => {
    if (storeNamesByPhone.size === 0) return conversations
    return conversations.map((c) => {
      const key = phoneLast9(c.phone || c.rawPhone)
      const storeNames = key ? storeNamesByPhone.get(key) : undefined
      if (!storeNames || storeNames.length === 0) return c

      const storeLabel = storeNames.join(' · ')
      const currentName = String(c.effectiveName || c.fuddiClientName || c.displayName || '').trim()
      const resolvedTitle =
        isPhoneLikeName(currentName) ||
        storeNames.some((n) => currentName.toLowerCase().includes(n.toLowerCase()))
          ? storeLabel
          : `${storeLabel} (${currentName})`

      const existingLabels = Array.isArray(c.labels) ? c.labels : []
      const hasStoreLabel = existingLabels.some((l) => l.toLowerCase() === 'tienda')

      return {
        ...c,
        effectiveName: resolvedTitle,
        displayName: resolvedTitle,
        labels: hasStoreLabel ? existingLabels : ['Tienda', ...existingLabels],
      }
    })
  }, [conversations, storeNamesByPhone])

  const enrichedExcludedContacts = useMemo(() => {
    if (storeNamesByPhone.size === 0) return excludedContacts
    return excludedContacts.map((c) => {
      const key = phoneLast9(c.phone)
      const storeNames = key ? storeNamesByPhone.get(key) : undefined
      if (!storeNames || storeNames.length === 0) return c
      return {
        ...c,
        displayName: storeNames.join(' · '),
      }
    })
  }, [excludedContacts, storeNamesByPhone])

  const pendingCount = useMemo(
    () => enrichedConversations.filter((c) => (c.status || 'pending') === 'pending').length,
    [enrichedConversations]
  )

  const liveActiveConv = useMemo(() => {
    if (!activeChat) return null
    return enrichedConversations.find((c) => (c.docId || c.id) === activeChat.docId) || activeChat.conversation
  }, [activeChat, enrichedConversations])

  const handleGoogleSignIn = async () => {
    setAccessError('')
    try {
      googleProvider.setCustomParameters({ prompt: 'select_account' })
      await signInWithPopup(auth, googleProvider)
    } catch (err: any) {
      setAccessError(err?.message || 'No se pudo iniciar sesión')
    }
  }

  if (access === 'checking' || access === 'granting') {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-gray-900"></div>
      </div>
    )
  }

  if (access === 'signed-out' || access === 'denied') {
    return (
      <div className="flex items-center justify-center py-20 px-4">
        <div className="max-w-sm w-full bg-white rounded-3xl border border-gray-100 shadow-sm p-8 text-center">
          <div className="w-14 h-14 mx-auto bg-emerald-50 rounded-2xl flex items-center justify-center text-emerald-700 mb-4">
            <i className="bi bi-chat-dots-fill text-2xl"></i>
          </div>
          <h1 className="text-xl font-black text-gray-900 tracking-tight leading-tight">Mensajes e Iris</h1>
          <p className="text-sm font-medium text-gray-500 leading-relaxed mt-2">
            Inicia sesión con tu cuenta de Google autorizada para gestionar el WhatsApp Administrador, los mensajes e Iris.
          </p>
          {accessError && (
            <p className="mt-4 text-xs font-bold text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3 py-2">
              {accessError}
            </p>
          )}
          {user ? (
            <p className="mt-4 text-xs font-medium text-gray-500">Sesión actual: {user.email}</p>
          ) : null}
          <button
            onClick={handleGoogleSignIn}
            className="mt-6 w-full bg-gray-900 hover:bg-gray-800 text-white py-3 rounded-2xl text-xs font-bold uppercase tracking-wider transition-all active:scale-95 flex items-center justify-center gap-2"
          >
            <i className="bi bi-google"></i>
            {user ? 'Usar otra cuenta' : 'Iniciar sesión con Google'}
          </button>
        </div>
      </div>
    )
  }

  const waConnected = waStatus === 'connected'
  const waConnecting = waStatus === 'qr' || waStatus === 'connecting'

  const settingsControl = (
    <div className="relative shrink-0" ref={settingsMenuRef}>
      <button
        type="button"
        aria-label="Configuración"
        aria-haspopup="true"
        aria-expanded={showSettingsMenu}
        aria-controls="admin-messages-settings"
        title="Configuración"
        onClick={() => setShowSettingsMenu((open) => !open)}
        className={`w-10 h-10 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer ${
          showSettingsMenu
            ? 'bg-slate-100 border-slate-300 text-slate-900'
            : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50 hover:text-gray-900'
        }`}
      >
        <i className="bi bi-gear-fill text-base"></i>
      </button>

      {showSettingsMenu && (
        <div
          id="admin-messages-settings"
          className="absolute right-0 top-full z-50 mt-2 w-64 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl"
        >
          <button
            type="button"
            onClick={() => {
              setShowSettingsMenu(false)
              setShowWaModal(true)
            }}
            className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <span
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                waConnected
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <i className={`bi ${waConnected ? 'bi-sliders' : 'bi-qr-code-scan'} text-base`}></i>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-bold text-slate-800">
                {waPhone || (waConnected ? 'WhatsApp Admin' : 'Sin número vinculado')}
              </span>
              <span
                className={`block text-[10px] font-semibold ${
                  waConnected
                    ? 'text-emerald-700'
                    : waConnecting
                      ? 'text-amber-700'
                      : 'text-slate-500'
                }`}
              >
                {waConnected
                  ? 'Conectado'
                  : waConnecting
                    ? waStatus === 'qr'
                      ? 'Esperando escaneo'
                      : 'Conectando'
                    : 'Desconectado'}
              </span>
            </span>
            <i className="bi bi-chevron-right text-[10px] text-slate-400"></i>
          </button>

          <button
            type="button"
            onClick={() => handleSelectTab('iris')}
            className={`w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
              panelTab === 'iris' ? 'bg-violet-50' : 'hover:bg-slate-50'
            }`}
          >
            <span className="w-9 h-9 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center shrink-0">
              <i className="bi bi-stars text-base"></i>
            </span>
            <span className="text-xs font-bold text-slate-800">Iris (Agente IA)</span>
          </button>

          <div className="my-1 border-t border-slate-100"></div>

          <button
            type="button"
            onClick={() => handleSelectTab('messages')}
            className={`w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
              panelTab === 'messages' ? 'bg-emerald-50' : 'hover:bg-slate-50'
            }`}
          >
            <span className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <i className="bi bi-chat-dots-fill text-base"></i>
            </span>
            <span className="min-w-0 flex-1 text-xs font-bold text-slate-800">Mensajes</span>
            {pendingCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-700 leading-none">
                {pendingCount}
              </span>
            )}
          </button>
        </div>
      )}
    </div>
  )

  return (
    <div
      className={
        panelTab === 'messages'
          ? 'h-full min-h-0 flex flex-col overflow-hidden'
          : 'space-y-4'
      }
    >
      {/* Contenido de la pestaña activa */}
      {panelTab === 'messages' ? (
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] bg-white rounded-2xl border border-gray-200/80 shadow-xs overflow-hidden">
          <div
            className={`min-h-0 min-w-0 flex-col lg:flex border-r border-gray-200 ${
              activeChat ? 'hidden' : 'flex'
            }`}
          >
            <WhatsAppPendingModal
              isOpen={true}
              asPage={true}
              embedded={true}
              showActiveTab={true}
              showCloseButton={false}
              headerAction={settingsControl}
              businessId={ADMIN_INBOX_ID}
              conversations={enrichedConversations}
              excludedContacts={enrichedExcludedContacts}
              orders={[]}
              onClose={() => {}}
              onOpenChatView={openChat}
              onSelectConversation={(conv) => openChat(conv)}
              onCloseConversation={handleClose}
              onExcludeConversation={handleExclude}
              onUnexcludeContact={handleUnexclude}
              onReopenConversation={handleReopen}
              onRemoveConversation={handleRemove}
              onClearAll={handleClearAll}
            />
          </div>

          <div
            className={`min-h-0 min-w-0 flex-col ${
              activeChat ? 'flex' : 'hidden'
            } lg:flex`}
          >
            {activeChat && liveActiveConv ? (
              <WhatsAppChatPreorderView
                key={activeChat.docId}
                embedded={true}
                flushEmbedded={true}
                businessId={ADMIN_INBOX_ID}
                conversation={liveActiveConv}
                initialTab={activeChat.initialTab}
                initialProfile={activeChat.resolvedProfile}
                activeOrder={activeChat.activeOrder}
                clientOrders={[]}
                products={[]}
                onBack={() => setActiveChat(null)}
                onCreateOrder={() => {}}
                onCloseConversation={(docId) => {
                  void handleClose(docId)
                  setActiveChat(null)
                }}
                onExcludeConversation={handleExclude}
              />
            ) : activeChat ? (
              <div className="flex flex-1 items-center justify-center bg-slate-50">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-600"></div>
              </div>
            ) : (
              <div className="hidden lg:flex flex-1 flex-col items-center justify-center bg-slate-50 text-center px-6">
                <div className="w-16 h-16 rounded-2xl bg-white border border-slate-200 text-emerald-600 flex items-center justify-center shadow-sm">
                  <i className="bi bi-chat-dots text-3xl"></i>
                </div>
                <p className="mt-4 text-sm font-bold text-slate-700">Selecciona una conversación</p>
                <p className="mt-1 text-xs text-slate-500">Tus mensajes aparecerán aquí</p>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="pt-1">
          <div className="mb-3 flex justify-end">{settingsControl}</div>
          <AdminAiAgentPanel embedded />
        </div>
      )}

      <WhatsAppBaileysModal
        isOpen={showWaModal}
        businessId={ADMIN_WHATSAPP_ID}
        onClose={() => setShowWaModal(false)}
        onStatusChange={setWaStatus}
        onConnectionChange={(connInfo) => {
          setWaStatus(connInfo.status)
          setWaPhone(connInfo.connectedPhone || null)
        }}
      />
    </div>
  )
}

'use client'

import { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react'
import type { FirestoreClient } from '@/lib/database'

interface AuthContextType {
  user: FirestoreClient | null
  login: (user: FirestoreClient) => void
  logout: () => void
  isAuthenticated: boolean
  sessionRevokedNotice: string | null
  dismissSessionRevokedNotice: () => void
  logoutRevision: number
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

const CLIENT_SESSION_STORAGE_KEYS = [
  'fuddi_shop_user',
  'loginPhone',
  'clientData',
  'userSelectedLocation',
  'userSelectedLocationId',
  'userCoordinates',
] as const

function clearClientLocalStorage() {
  if (typeof window === 'undefined') return
  for (const key of CLIENT_SESSION_STORAGE_KEYS) {
    try {
      localStorage.removeItem(key)
    } catch {
      // Ignorar errores de storage bloqueado
    }
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<FirestoreClient | null>(null)
  const [sessionRevokedNotice, setSessionRevokedNotice] = useState<string | null>(null)
  const [logoutRevision, setLogoutRevision] = useState(0)

  // Versión de sesión aceptada en este navegador para el cliente actual.
  // Si en Firestore `sessionVersion` supera este valor, cerramos la sesión automáticamente.
  const acceptedSessionVersionRef = useRef<number>(0)
  const currentUserRef = useRef<FirestoreClient | null>(null)
  currentUserRef.current = user

  const triggerForcedLogout = useCallback((phone?: string) => {
    void import('@/lib/database')
      .then((m) => m.invalidatePhoneClientCache(phone))
      .catch(() => {})
    clearClientLocalStorage()
    acceptedSessionVersionRef.current = 0
    setUser(null)
    setLogoutRevision((prev) => prev + 1)
    setSessionRevokedNotice(
      'Tu sesión se cerró para actualizar tus datos. Ingresa tu número de celular actual para continuar.'
    )
  }, [])

  // Cargar usuario persistido al montar (sin cargar Firebase para visitantes invitados)
  useEffect(() => {
    let cancelled = false

    const hydrateSavedUser = async () => {
      try {
        const savedUser = localStorage.getItem('fuddi_shop_user')
        if (savedUser) {
          const localUser = JSON.parse(savedUser) as FirestoreClient
          const localVersion =
            typeof localUser.sessionVersion === 'number' ? localUser.sessionVersion : 0
          acceptedSessionVersionRef.current = localVersion

          // Si el registro guardado no tenía `id`, intentar resolverlo por celular
          if (!localUser.id && localUser.celular) {
            setUser({ ...localUser, sessionVersion: localVersion })
            const { searchClientByPhone } = await import('@/lib/database')
            if (cancelled) return
            const resolved = await searchClientByPhone(localUser.celular, true)
            if (cancelled) return
            if (resolved) {
              const remoteVersion =
                typeof resolved.sessionVersion === 'number' ? resolved.sessionVersion : 0
              if (remoteVersion > localVersion) {
                triggerForcedLogout(localUser.celular)
                return
              }
              const hydrated: FirestoreClient = {
                ...resolved,
                sessionVersion: localVersion,
              }
              setUser(hydrated)
              localStorage.setItem('fuddi_shop_user', JSON.stringify(hydrated))
            }
            return
          }

          setUser({ ...localUser, sessionVersion: localVersion })
          return
        }

        // Limpieza de sesiones legacy (`clientData` / `loginPhone`) si ya fueron revocadas
        const legacyClientRaw = localStorage.getItem('clientData')
        if (legacyClientRaw) {
          try {
            const legacy = JSON.parse(legacyClientRaw) as Partial<FirestoreClient>
            const legacyVersion =
              typeof legacy.sessionVersion === 'number' ? legacy.sessionVersion : 0
            if (legacy.id) {
              const { getClientById } = await import('@/lib/database')
              if (cancelled) return
              const fresh = await getClientById(legacy.id)
              if (cancelled) return
              if (!fresh || (typeof fresh.sessionVersion === 'number' ? fresh.sessionVersion : 0) > legacyVersion) {
                clearClientLocalStorage()
              }
            }
          } catch {
            clearClientLocalStorage()
          }
        }
      } catch (error) {
        console.error('Error parsing/hydrating saved user:', error)
        clearClientLocalStorage()
      }
    }

    void hydrateSavedUser()
    return () => {
      cancelled = true
    }
  }, [triggerForcedLogout])

  // Suscripción en tiempo real al documento del cliente en Firestore (carga diferida solo si hay sesión activa)
  useEffect(() => {
    const activeUserId = user?.id
    if (!activeUserId) return

    let cancelled = false
    let unsubscribe: (() => void) | null = null

    void Promise.all([
      import('firebase/firestore'),
      import('@/lib/firebase-firestore'),
    ])
      .then(([{ doc, onSnapshot }, { db }]) => {
        if (cancelled) return
        const clientRef = doc(db, 'clients', activeUserId)
        unsubscribe = onSnapshot(
          clientRef,
          (snap) => {
            const activeUser = currentUserRef.current
            if (!activeUser || activeUser.id !== activeUserId) return

            if (!snap.exists()) {
              // Solo cerrar sesión si el servidor confirmó que el documento ya no existe
              if (!snap.metadata.fromCache) {
                triggerForcedLogout(activeUser.celular)
              }
              return
            }

            const data = snap.data() || {}
            const remoteVersion =
              typeof data.sessionVersion === 'number' ? data.sessionVersion : 0
            const localVersion = acceptedSessionVersionRef.current

            if (remoteVersion > localVersion) {
              triggerForcedLogout(activeUser.celular || data.celular)
              return
            }

            const nextUser: FirestoreClient = {
              ...activeUser,
              id: snap.id,
              nombres: data.nombres ?? activeUser.nombres ?? '',
              celular: data.celular ?? activeUser.celular ?? '',
              email: data.email ?? activeUser.email ?? '',
              photoURL: data.photoURL ?? activeUser.photoURL ?? '',
              fecha_de_registro: data.fecha_de_registro ?? activeUser.fecha_de_registro ?? '',
              pinHash: data.pinHash !== undefined ? data.pinHash : activeUser.pinHash ?? null,
              notas: data.notas ?? activeUser.notas ?? '',
              telegramChatId: data.telegramChatId ?? activeUser.telegramChatId,
              googleEmail: data.googleEmail ?? activeUser.googleEmail,
              googleUid: data.googleUid ?? activeUser.googleUid,
              sessionVersion: localVersion,
            }

            const hasChanged =
              nextUser.nombres !== activeUser.nombres ||
              nextUser.celular !== activeUser.celular ||
              nextUser.email !== activeUser.email ||
              nextUser.photoURL !== activeUser.photoURL ||
              nextUser.pinHash !== activeUser.pinHash ||
              nextUser.notas !== activeUser.notas ||
              nextUser.telegramChatId !== activeUser.telegramChatId ||
              nextUser.googleEmail !== activeUser.googleEmail ||
              nextUser.googleUid !== activeUser.googleUid

            if (hasChanged) {
              setUser(nextUser)
              try {
                localStorage.setItem('fuddi_shop_user', JSON.stringify(nextUser))
              } catch {
                // Ignorar errores de storage
              }
            }
          },
          (error) => {
            console.warn('Error observando sesión de cliente en Firestore:', error)
          }
        )
      })
      .catch((error) => {
        console.warn('Error cargando SDK de Firestore para sesión:', error)
      })

    return () => {
      cancelled = true
      if (unsubscribe) unsubscribe()
    }
  }, [user?.id, triggerForcedLogout])

  const login = useCallback((userData: FirestoreClient) => {
    const prevUser = currentUserRef.current
    const resolvedVersion =
      typeof userData.sessionVersion === 'number'
        ? userData.sessionVersion
        : prevUser && prevUser.id === userData.id
          ? acceptedSessionVersionRef.current
          : 0

    const normalizedUser: FirestoreClient = {
      ...userData,
      sessionVersion: resolvedVersion,
    }

    acceptedSessionVersionRef.current = resolvedVersion
    setSessionRevokedNotice(null)
    setUser(normalizedUser)
    try {
      localStorage.setItem('fuddi_shop_user', JSON.stringify(normalizedUser))
    } catch {
      // Ignorar errores de storage
    }
  }, [])

  const logout = useCallback(() => {
    clearClientLocalStorage()
    acceptedSessionVersionRef.current = 0
    setSessionRevokedNotice(null)
    setUser(null)
    setLogoutRevision((prev) => prev + 1)
  }, [])

  const dismissSessionRevokedNotice = useCallback(() => {
    setSessionRevokedNotice(null)
  }, [])

  return (
    <AuthContext.Provider value={{
      user,
      login,
      logout,
      isAuthenticated: !!user,
      sessionRevokedNotice,
      dismissSessionRevokedNotice,
      logoutRevision,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}

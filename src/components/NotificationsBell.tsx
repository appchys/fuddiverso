'use client'

import { useState, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { db } from '@/lib/firebase'
import { collection, query, where, orderBy, onSnapshot, updateDoc, doc, addDoc, serverTimestamp } from 'firebase/firestore'
import { Order } from '@/types'

interface Notification {
  id: string
  orderId?: string
  type: 'new_order' | 'order_status_change' | 'qr_scan' | 'rating' | 'stock_out'
  title: string
  message: string
  createdAt: any
  read: boolean
  orderData?: Partial<Order>
  qrCodeName?: string
  scannedCount?: number
  isCompleted?: boolean
  userId?: string
  rating?: number
  review?: string
  clientName?: string
  clientPhone?: string
  productId?: string
  productName?: string
  variantName?: string
}

interface NotificationsBellProps {
  businessId: string
  onNewOrder?: (order: Order) => void
}

export default function NotificationsBell({ businessId, onNewOrder }: NotificationsBellProps) {
  const router = useRouter()
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [showDropdown, setShowDropdown] = useState(false)
  const [loading, setLoading] = useState(true)
  const audioRef = useRef<HTMLAudioElement>(null)
  const lastProcessedNotificationIdRef = useRef<string | null>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const [audioInitialized, setAudioInitialized] = useState(false)

  // Inicializar audio con la primera interacción del usuario
  useEffect(() => {
    const initializeAudio = () => {
      if (!audioInitialized && audioRef.current) {
        audioRef.current.volume = 0.3
        audioRef.current.play().catch(() => {
          // Silenciar error si no se puede reproducir automáticamente
        }).then(() => {
          if (audioRef.current) {
            audioRef.current.pause()
            audioRef.current.currentTime = 0
          }
        })
        setAudioInitialized(true)
        document.removeEventListener('click', initializeAudio)
        document.removeEventListener('keydown', initializeAudio)
      }
    }

    document.addEventListener('click', initializeAudio)
    document.addEventListener('keydown', initializeAudio)

    return () => {
      document.removeEventListener('click', initializeAudio)
      document.removeEventListener('keydown', initializeAudio)
    }
  }, [audioInitialized])

  // Función para reproducir un sonido de notificación
  const playNotificationSound = () => {
    try {
      // Usar el archivo MP3 si está disponible y el audio está inicializado
      if (audioRef.current && audioInitialized) {
        audioRef.current.currentTime = 0
        audioRef.current.play().catch(() => {
          // Si falla el MP3, usar el sonido generado como fallback
          playGeneratedSound()
        })
      } else {
        // Fallback al sonido generado si el MP3 no está listo
        playGeneratedSound()
      }
    } catch (error) {
      // Fallback final al sonido generado
      playGeneratedSound()
    }
  }

  // Función fallback con sonido generado
  const playGeneratedSound = () => {
    try {
      const audioContext = new (window.AudioContext || (window as any).webkitAudioContext)()

      if (audioContext.state === 'suspended') {
        const resume = () => {
          audioContext.resume().then(() => {
            document.removeEventListener('click', resume)
            document.removeEventListener('keydown', resume)
            makeBeep(audioContext)
          })
        }
        document.addEventListener('click', resume)
        document.addEventListener('keydown', resume)
        return
      }

      makeBeep(audioContext)
    } catch (error) {
    }
  }

  // Helper para crear el pitido
  const makeBeep = (audioContext: AudioContext) => {
    const now = audioContext.currentTime
    const osc1 = audioContext.createOscillator()
    const osc2 = audioContext.createOscillator()
    const gain = audioContext.createGain()

    osc1.connect(gain)
    osc2.connect(gain)
    gain.connect(audioContext.destination)

    gain.gain.setValueAtTime(0.1, now)
    osc1.frequency.setValueAtTime(800, now)
    osc1.start(now)
    osc1.stop(now + 0.1)

    osc2.frequency.setValueAtTime(1000, now + 0.1)
    osc2.start(now + 0.1)
    osc2.stop(now + 0.2)

    gain.gain.setValueAtTime(0.1, now + 0.2)
    gain.gain.setValueAtTime(0, now + 0.21)
  }

  // Escuchar notificaciones en tiempo real desde Firebase
  useEffect(() => {
    if (!businessId) return

    let unsubscribe: (() => void) | null = null

    try {
      // Query ordenadas por fecha más reciente primero
      const q = query(
        collection(db, 'businesses', businessId, 'notifications'),
        orderBy('createdAt', 'desc')
      )

      // Listener en tiempo real - cualquier cambio en Firebase se refleja aquí
      unsubscribe = onSnapshot(
        q,
        (snapshot) => {
          const notifs: Notification[] = []
          let hasNewNotification = false

          snapshot.forEach((doc) => {
            const data = doc.data()
            const notif: Notification = {
              id: doc.id,
              ...data,
              // Asegurar que el campo read existe
              read: data.read ?? false,
              createdAt: data.createdAt
            } as Notification

            // Omitir notificaciones de nuevos pedidos en la campana
            if (notif.type === 'new_order') {
              return
            }

            notifs.push(notif)

            // Detectar si es una notificación nueva (no hemos visto este ID antes)
            if (
              notif.id !== lastProcessedNotificationIdRef.current &&
              !lastProcessedNotificationIdRef.current
            ) {
              hasNewNotification = true
              lastProcessedNotificationIdRef.current = notif.id
            }
          })

          // Actualizar estado con notificaciones de Firebase
          setNotifications(notifs)
          setLoading(false)

          // Reproducir sonido solo si hay una notificación completamente nueva
          if (hasNewNotification) {
            playNotificationSound()
          }
        },
        (error) => {
          // Solo loguear errores importantes
          if ((error as any).code === 'permission-denied') {
            console.debug(
              'No permission to read notifications (expected if user not authenticated)'
            )
          } else {
            console.error('Error listening to notifications:', error)
          }
          setLoading(false)
        }
      )
    } catch (error) {
      console.error('Error setting up notification listener:', error)
      setLoading(false)
    }

    // Cleanup: desuscribirse cuando el componente se desmonta
    return () => {
      if (unsubscribe) {
        unsubscribe()
      }
    }
  }, [businessId])

  // Close notifications dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setShowDropdown(false)
      }
    }

    if (showDropdown) {
      document.addEventListener('mousedown', handleClickOutside)
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [showDropdown])



  // Marcar notificación como leída (se sincroniza en Firebase)
  const markAsRead = async (notificationId: string) => {
    try {
      // Actualizar en Firebase de inmediato
      const notifRef = doc(
        db,
        'businesses',
        businessId,
        'notifications',
        notificationId
      )

      // Usar updateDoc para actualizar solo el campo read
      // El listener onSnapshot detectará este cambio automáticamente
      await updateDoc(notifRef, {
        read: true
      })
    } catch (error) {
      console.error(
        `[NotificationsBell] Error marking notification ${notificationId} as read:`,
        error
      )
      // No mostrar error al usuario, continuamos normalmente
    }
  }

  // Marcar todas como leídas (se sincroniza en Firebase)
  const markAllAsRead = async () => {
    try {
      const unreadNotifications = notifications.filter((n) => !n.read)

      if (unreadNotifications.length === 0) {
        return // Nada que hacer
      }

      // Ejecutar todas las actualizaciones en paralelo para mayor rapidez
      const updatePromises = unreadNotifications.map((notif) => markAsRead(notif.id))

      await Promise.all(updatePromises)

      console.log(
        `[NotificationsBell] ${unreadNotifications.length} notificaciones marcadas como leídas`
      )
    } catch (error) {
      console.error('[NotificationsBell] Error marking all as read:', error)
      // No mostrar error al usuario, continuamos normalmente
    }
  }

  // Manejar clic en notificación
  const handleNotificationClick = async (notif: Notification) => {
    // Marcar como leída si aún no lo está
    if (!notif.read) {
      await markAsRead(notif.id)
    }

    // Si es una notificación de QR, navegar a la página de estadísticas
    if (notif.type === 'qr_scan') {
      setShowDropdown(false)
      router.push(`/business/qr-codes?tab=users`)
    }

    // Si es una notificación de stock_out, navegar a la pestaña de productos
    if (notif.type === 'stock_out') {
      setShowDropdown(false)
      router.push(`/business/dashboard?tab=profile&subtab=products`)
    }
  }

  const unreadCount = notifications.filter(n => !n.read).length

  return (
    <div className="relative" ref={dropdownRef}>
      {/* Elemento de audio silencioso para reproducir el sonido de notificación */}
      <audio
        ref={audioRef}
        preload="auto"
        crossOrigin="anonymous"
        style={{ display: 'none' }}
      >
        <source src="/notification-sound.mp3" type="audio/mpeg" />
      </audio>

      {/* Botón de campana */}
      <button
        onClick={() => setShowDropdown(!showDropdown)}
        className="relative p-2 text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-lg transition-colors"
        title="Notificaciones"
      >
        <i className="bi bi-bell text-lg"></i>
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center font-bold">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {/* Dropdown de notificaciones */}
      {showDropdown && (
        <div className="fixed md:absolute inset-0 md:inset-auto md:right-0 md:mt-2 md:w-80 bg-white rounded-lg shadow-xl border border-gray-200 z-50 md:max-h-screen md:overflow-hidden flex flex-col md:rounded-lg">
          {/* Header */}
          <div className="p-4 border-b bg-gray-50 flex justify-between items-center sticky top-0">
            <h3 className="font-semibold text-gray-900">Notificaciones</h3>
            {unreadCount > 0 && (
              <button
                onClick={markAllAsRead}
                className="text-xs text-blue-600 hover:text-blue-700 font-medium"
              >
                Marcar todas como leídas
              </button>
            )}
            {/* Botón cerrar solo en mobile */}
            <button
              onClick={() => setShowDropdown(false)}
              className="md:hidden ml-2 text-gray-500 hover:text-gray-700"
            >
              <i className="bi bi-x-lg text-lg"></i>
            </button>
          </div>

          {/* Contenido */}
          {loading ? (
            <div className="p-4 text-center text-gray-500">
              <i className="bi bi-hourglass-split text-lg animate-spin"></i>
              <p className="text-sm mt-2">Cargando...</p>
            </div>
          ) : notifications.length === 0 ? (
            <div className="p-8 text-center text-gray-500">
              <i className="bi bi-bell-slash text-3xl mb-2 block text-gray-300"></i>
              <p className="text-sm">No hay notificaciones</p>
            </div>
          ) : (
            <div className="overflow-y-auto flex-1">
              {notifications.map((notif) => {
                if (notif.type === 'rating') {
                  const isProductRating =
                    Boolean(notif.productId || notif.productName) ||
                    /producto/i.test(notif.title || '')
                  const productLabel = (() => {
                    if (notif.productName) {
                      return notif.variantName
                        ? `${notif.productName} (${notif.variantName})`
                        : notif.productName
                    }
                    const match = (notif.message || '').match(/calific[oó]\s+"([^"]+)"/i)
                    return match?.[1] || ''
                  })()
                  const starCount = Math.max(0, Math.min(5, Math.round(Number(notif.rating || 0))))
                  const cleanReview = (notif.review || '').trim()
                  const timeAgo = formatTimeAgo(notif.createdAt)

                  return (
                    <div
                      key={notif.id}
                      onClick={() => handleNotificationClick(notif)}
                      className={`px-4 py-3 border-b border-gray-100 cursor-pointer transition-colors hover:bg-gray-50 ${
                        notif.read ? 'bg-white' : 'bg-blue-50/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0 space-y-0.5">
                          <div className="flex items-center justify-between gap-2 text-sm leading-snug">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <i className="bi bi-star-fill text-amber-400 text-xs shrink-0"></i>
                              <span className="font-bold text-gray-900 truncate">
                                {isProductRating ? 'Opinión en producto' : 'Calificación de tienda'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {timeAgo && (
                                <span className="text-[11px] text-gray-400 font-normal whitespace-nowrap">
                                  {timeAgo}
                                </span>
                              )}
                              {!notif.read && (
                                <span className="w-2 h-2 bg-blue-600 rounded-full shrink-0"></span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center flex-wrap gap-x-1.5 text-sm leading-snug text-gray-800">
                            <span className="font-medium">{notif.clientName || 'Cliente'}</span>
                            {starCount > 0 && (
                              <>
                                <span className="text-gray-400">·</span>
                                <span
                                  className="inline-flex items-center gap-0.5 leading-none"
                                  aria-label={`${starCount} de 5 estrellas`}
                                >
                                  {Array.from({ length: starCount }).map((_, idx) => (
                                    <i key={idx} className="bi bi-star-fill text-amber-400 text-[11px]"></i>
                                  ))}
                                </span>
                              </>
                            )}
                          </div>

                          {(cleanReview || (isProductRating && productLabel)) && (
                            <p className="text-sm text-gray-700 leading-snug pt-0.5">
                              {cleanReview && <span>&ldquo;{cleanReview}&rdquo;</span>}
                              {cleanReview && isProductRating && productLabel && (
                                <span className="text-gray-400"> — </span>
                              )}
                              {isProductRating && productLabel && (
                                <span>
                                  <em className="text-gray-500">sobre</em>{' '}
                                  <span className="font-semibold text-gray-900">{productLabel}</span>
                                </span>
                              )}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                }

                const otherTimeAgo = formatTimeAgo(notif.createdAt)
                return (
                <div
                  key={notif.id}
                  onClick={() => handleNotificationClick(notif)}
                  className={`px-4 py-3 border-b border-gray-100 cursor-pointer transition-colors hover:bg-gray-50 ${notif.read ? 'bg-white' : 'bg-blue-50/70'
                    }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center min-w-0">
                          {notif.type === 'new_order' && (
                            <i className="bi bi-bag-check text-green-600 mr-2 shrink-0"></i>
                          )}
                          {notif.type === 'qr_scan' && (
                            <i className={`bi text-blue-600 mr-2 shrink-0 ${notif.isCompleted ? 'bi-check-circle-fill text-green-600' : 'bi-qr-code'}`}></i>
                          )}
                          {notif.type === 'stock_out' && (
                            <i className="bi bi-box-seam text-amber-500 mr-2 text-base shrink-0"></i>
                          )}
                          <h4 className={`font-semibold text-sm truncate ${notif.read ? 'text-gray-700' : 'text-gray-900'
                            }`}>
                            {notif.title}
                          </h4>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {otherTimeAgo && (
                            <span className="text-[11px] text-gray-400 font-normal whitespace-nowrap">
                              {otherTimeAgo}
                            </span>
                          )}
                          {!notif.read && (
                            <span className="w-2 h-2 bg-blue-600 rounded-full shrink-0"></span>
                          )}
                        </div>
                      </div>
                      <p className="text-sm text-gray-600 mt-1">{notif.message}</p>

                      {/* Badge para notificación de stock */}
                      {notif.type === 'stock_out' && (
                        <div className="mt-2 text-xs text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 inline-flex items-center">
                          <i className="bi bi-exclamation-triangle-fill text-amber-600 me-1"></i>
                          <span>{notif.variantName ? `${notif.productName || 'Producto'} (${notif.variantName})` : (notif.productName || 'Producto agotado')}</span>
                        </div>
                      )}

                      {/* Detalles de la orden si está disponible */}
                      {notif.orderData && notif.type === 'new_order' && (
                        <div className="mt-2 text-xs text-gray-600 space-y-1">
                          {notif.orderData.items && notif.orderData.items.length > 0 && (
                            <div>
                              <p className="font-semibold text-gray-700 mb-1">
                                <i className="bi bi-list me-1"></i>
                                Elementos:
                              </p>
                              <ul className="ml-4 space-y-0.5">
                                {notif.orderData.items.map((item: any, idx: number) => (
                                  <li key={idx} className="text-gray-600">
                                    • {item.name} x{item.quantity} - ${(item.price * item.quantity).toFixed(2)}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                          <p className="border-t pt-1 mt-1 font-semibold text-gray-700">
                            <strong>Total:</strong> ${notif.orderData.total?.toFixed(2)}
                          </p>
                        </div>
                      )}

                      {/* Detalles del QR si está disponible */}
                      {notif.type === 'qr_scan' && (
                        <div className="mt-2 text-xs text-gray-500 space-y-1">
                          {notif.scannedCount !== undefined && (
                            <p>
                              <i className="bi bi-check-circle me-1"></i>
                              <strong>{notif.scannedCount}</strong> de <strong>5</strong> códigos
                            </p>
                          )}
                          {notif.isCompleted && (
                            <p className="text-green-600 font-medium">
                              <i className="bi bi-star-fill text-amber-400 me-1"></i>
                              ¡Colección completada!
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                )
              })}
            </div>
          )}

          {/* Footer */}
          {notifications.length > 0 && (
            <div className="p-3 border-t bg-gray-50 text-center">
              <button className="text-sm text-blue-600 hover:text-blue-700 font-medium">
                Ver todas las notificaciones
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// Función auxiliar para formatear tiempo relativo
function formatTimeAgo(date: any): string {
  if (!date) return ''

  let timestamp: number
  if (date.toMillis) {
    // Firestore Timestamp
    timestamp = date.toMillis()
  } else if (date instanceof Date) {
    timestamp = date.getTime()
  } else if (typeof date === 'number') {
    timestamp = date
  } else {
    return ''
  }

  const now = new Date().getTime()
  const diff = now - timestamp

  const seconds = Math.floor(diff / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (seconds < 60) return 'Hace unos segundos'
  if (minutes < 60) return `Hace ${minutes}m`
  if (hours < 24) return `Hace ${hours}h`
  if (days < 7) return `Hace ${days}d`

  const dateObj = new Date(timestamp)
  return dateObj.toLocaleDateString('es-EC')
}

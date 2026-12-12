'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { doc, onSnapshot } from 'firebase/firestore'
import {
  ArrowUp,
  Bell,
  CheckCheck,
  Gift,
  Heart,
  MessageSquare,
  Package,
  Store,
  X
} from 'lucide-react'
import { db } from '@/lib/firebase'
import {
  ClientNotification,
  addStoreRatingReply,
  markClientNotificationAsRead,
  toggleRatingLike
} from '@/lib/database'
import { formatRelativeTime } from '@/lib/date-utils'
import { getClientInitials, getGoogleAvatarColor } from '@/lib/avatar-utils'
import StarRating from '@/components/StarRating'

interface OrderNotificationsModalProps {
  isOpen: boolean
  onClose: () => void
  notifications: ClientNotification[]
  loading?: boolean
  currentUser: {
    identifier: string
    name: string
    phone: string
    photo?: string
    isStoreAdmin?: boolean
    businessName?: string
    businessImage?: string
    businessOwnerId?: string
  }
}

export default function OrderNotificationsModal({
  isOpen,
  onClose,
  notifications,
  loading = false,
  currentUser
}: OrderNotificationsModalProps) {
  const router = useRouter()

  // Estado del modal de detalle de opinión (al clicar una notificación de comentario o reacción)
  const [selectedRatingTarget, setSelectedRatingTarget] = useState<{
    businessId: string
    ratingId: string
    businessName?: string
  } | null>(null)
  const [ratingDetail, setRatingDetail] = useState<any | null>(null)
  const [loadingRatingDetail, setLoadingRatingDetail] = useState(false)
  const [replyText, setReplyText] = useState('')
  const [sendingReply, setSendingReply] = useState(false)
  const [markingAll, setMarkingAll] = useState(false)

  // Escuchar en tiempo real la opinión seleccionada
  useEffect(() => {
    if (!selectedRatingTarget) {
      setRatingDetail(null)
      setReplyText('')
      return
    }

    setLoadingRatingDetail(true)
    const ratingRef = doc(
      db,
      'businesses',
      selectedRatingTarget.businessId,
      'ratings',
      selectedRatingTarget.ratingId
    )

    const unsubscribe = onSnapshot(
      ratingRef,
      (snap) => {
        if (snap.exists()) {
          setRatingDetail({ id: snap.id, ...snap.data() })
        } else {
          setRatingDetail(null)
        }
        setLoadingRatingDetail(false)
      },
      (err) => {
        console.error('Error escuchando detalle de opinión:', err)
        setLoadingRatingDetail(false)
      }
    )

    return () => unsubscribe()
  }, [selectedRatingTarget?.businessId, selectedRatingTarget?.ratingId])

  if (!isOpen && !selectedRatingTarget) return null
  if (typeof document === 'undefined') return null

  const unreadList = notifications.filter((n) => !n.read)

  const handleNotificationClick = async (notification: ClientNotification) => {
    if (notification.id && !notification.read) {
      markClientNotificationAsRead(notification.id).catch(() => {})
    }

    if (
      (notification.type === 'rating_like' || notification.type === 'rating_comment') &&
      notification.businessId &&
      notification.ratingId
    ) {
      setSelectedRatingTarget({
        businessId: notification.businessId,
        ratingId: notification.ratingId,
        businessName: notification.businessName
      })
      return
    }

    if (notification.type === 'order_tracking' && notification.orderId) {
      onClose()
      router.push(`/o/${notification.orderId}`)
      return
    }
  }

  const handleMarkAllRead = async () => {
    if (unreadList.length === 0 || markingAll) return
    setMarkingAll(true)
    try {
      await Promise.all(
        unreadList
          .filter((n) => Boolean(n.id))
          .map((n) => markClientNotificationAsRead(n.id!))
      )
    } catch (err) {
      console.error('Error marcando todas las notificaciones como leídas:', err)
    } finally {
      setMarkingAll(false)
    }
  }

  const handleToggleLikeInModal = async () => {
    if (!selectedRatingTarget || !ratingDetail) return
    if (!currentUser.identifier) {
      alert('Por favor inicia sesión para reaccionar a las opiniones.')
      return
    }
    try {
      await toggleRatingLike(
        selectedRatingTarget.businessId,
        selectedRatingTarget.ratingId,
        currentUser.identifier,
        currentUser.name
      )
    } catch (err) {
      console.error('Error al reaccionar en modal de opinión:', err)
    }
  }

  const handleSendReplyInModal = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedRatingTarget || !replyText.trim()) return
    if (!currentUser.identifier) {
      alert('Por favor inicia sesión para responder.')
      return
    }

    setSendingReply(true)
    const textToSend = replyText.trim()
    setReplyText('')
    try {
      await addStoreRatingReply(
        selectedRatingTarget.businessId,
        selectedRatingTarget.ratingId,
        {
          userName: currentUser.isStoreAdmin
            ? currentUser.businessName || 'Tienda'
            : currentUser.name,
          userPhone: currentUser.phone,
          userPhoto: currentUser.isStoreAdmin
            ? currentUser.businessImage || ''
            : currentUser.photo || '',
          comment: textToSend,
          isBusinessReply: Boolean(currentUser.isStoreAdmin),
          businessReplyName: currentUser.isStoreAdmin
            ? currentUser.businessName || 'Tienda'
            : undefined,
          businessOwnerId: currentUser.isStoreAdmin ? currentUser.businessOwnerId : undefined
        }
      )
    } catch (err) {
      console.error('Error respondiendo opinión desde modal:', err)
      setReplyText(textToSend)
    } finally {
      setSendingReply(false)
    }
  }

  const renderNotificationIcon = (type: ClientNotification['type']) => {
    switch (type) {
      case 'rating_like':
        return (
          <div className="w-9 h-9 rounded-2xl bg-rose-50 border border-rose-100 text-rose-500 flex items-center justify-center shrink-0">
            <Heart size={16} className="fill-rose-500" />
          </div>
        )
      case 'rating_comment':
        return (
          <div className="w-9 h-9 rounded-2xl bg-amber-50 border border-amber-100 text-amber-600 flex items-center justify-center shrink-0">
            <MessageSquare size={16} />
          </div>
        )
      case 'order_tracking':
        return (
          <div className="w-9 h-9 rounded-2xl bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
            <Package size={16} />
          </div>
        )
      default:
        return (
          <div className="w-9 h-9 rounded-2xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center shrink-0">
            <Gift size={16} />
          </div>
        )
    }
  }

  const likes: string[] = Array.isArray(ratingDetail?.likes) ? ratingDetail.likes : []
  const isLikedByMe = currentUser.identifier ? likes.includes(currentUser.identifier) : false
  const replies: any[] = Array.isArray(ratingDetail?.replies) ? ratingDetail.replies : []
  const productRatings: any[] = Array.isArray(ratingDetail?.productRatings)
    ? ratingDetail.productRatings
    : []

  return createPortal(
    <>
      {/* 1. Modal de lista de notificaciones */}
      {isOpen && (
        <div className="fixed inset-0 z-[210] flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity"
            onClick={onClose}
          />

          <div className="relative z-10 w-full max-w-md max-h-[85vh] bg-white border border-gray-100 rounded-[28px] shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200">
            {/* Cabecera */}
            <div className="border-b border-gray-100 px-5 py-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-2xl bg-gray-900 text-white flex items-center justify-center shrink-0">
                  <Bell size={16} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-black tracking-tight text-gray-900 leading-tight">
                    Notificaciones
                  </h3>
                  <p className="text-[11px] font-medium text-gray-500">
                    {unreadList.length > 0
                      ? `${unreadList.length} sin leer`
                      : 'Al día con tus avisos'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {unreadList.length > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    disabled={markingAll}
                    title="Marcar todas como leídas"
                    className="px-2.5 py-1.5 !min-h-0 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-[11px] font-bold inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                  >
                    <CheckCheck size={13} />
                    <span>Leídas</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Cerrar notificaciones"
                  className="w-9 h-9 !min-h-0 !min-w-0 p-0 aspect-square rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 hover:text-gray-900 flex items-center justify-center transition-colors shrink-0"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Lista */}
            <div className="flex-1 overflow-y-auto divide-y divide-gray-100">
              {loading && notifications.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <div className="w-7 h-7 rounded-full border-2 border-gray-200 border-t-gray-900 animate-spin mx-auto" />
                  <p className="text-xs font-medium text-gray-500">Cargando notificaciones...</p>
                </div>
              ) : notifications.length === 0 ? (
                <div className="py-14 px-6 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-gray-50 border border-gray-100 text-gray-400 flex items-center justify-center mx-auto">
                    <Bell size={20} />
                  </div>
                  <p className="text-xs font-black text-gray-900 uppercase tracking-wider">
                    No tienes notificaciones aún
                  </p>
                  <p className="text-xs font-medium text-gray-500 leading-relaxed max-w-xs mx-auto">
                    Aquí verás avisos de tus pedidos y cuando alguien comente o reaccione a tus opiniones.
                  </p>
                </div>
              ) : (
                notifications.map((notif) => {
                  const isRatingNotif =
                    (notif.type === 'rating_like' || notif.type === 'rating_comment') &&
                    Boolean(notif.businessId && notif.ratingId)

                  return (
                    <button
                      key={notif.id}
                      type="button"
                      onClick={() => handleNotificationClick(notif)}
                      className={`w-full text-left px-5 py-3.5 flex items-start gap-3 transition-colors hover:bg-gray-50 ${
                        !notif.read ? 'bg-red-50/35' : 'bg-white'
                      }`}
                    >
                      {renderNotificationIcon(notif.type)}

                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-xs font-black text-gray-900 leading-snug">
                            {notif.title}
                          </p>
                          {!notif.read && (
                            <span className="w-2 h-2 rounded-full bg-red-600 shrink-0 mt-1" />
                          )}
                        </div>
                        <p className="text-xs font-medium text-gray-600 leading-relaxed">
                          {notif.message}
                        </p>
                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[10px] font-bold text-gray-400">
                            {(notif as any).updatedAt || notif.createdAt
                              ? formatRelativeTime((notif as any).updatedAt || notif.createdAt)
                              : 'Reciente'}
                          </span>
                          {isRatingNotif && (
                            <span className="text-[10px] font-black text-gray-900 uppercase tracking-wider">
                              Ver opinión →
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* 2. Modal de detalle de la opinión con respuestas y reacciones */}
      {selectedRatingTarget && (
        <div className="fixed inset-0 z-[230] flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/65 backdrop-blur-sm transition-opacity"
            onClick={() => setSelectedRatingTarget(null)}
          />

          <div className="relative z-10 w-full max-w-md max-h-[88vh] bg-white border border-gray-100 rounded-[28px] shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200">
            {/* Cabecera del modal de opinión */}
            <div className="border-b border-gray-100 px-5 py-4 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-amber-50 border border-amber-100 text-amber-500 flex items-center justify-center shrink-0">
                  <Store size={15} />
                </div>
                <div className="min-w-0">
                  <h4 className="text-sm font-black text-gray-900 truncate leading-tight">
                    Opinión en {selectedRatingTarget.businessName || 'Fuddi'}
                  </h4>
                  <p className="text-[11px] font-medium text-gray-500">
                    Reacciones y respuestas
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedRatingTarget(null)}
                aria-label="Cerrar detalle de opinión"
                className="w-9 h-9 !min-h-0 !min-w-0 p-0 aspect-square rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 hover:text-gray-900 flex items-center justify-center transition-colors shrink-0"
              >
                <X size={16} />
              </button>
            </div>

            {/* Cuerpo */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {loadingRatingDetail ? (
                <div className="py-12 text-center space-y-2">
                  <div className="w-7 h-7 rounded-full border-2 border-gray-200 border-t-gray-900 animate-spin mx-auto" />
                  <p className="text-xs font-medium text-gray-500">Cargando opinión...</p>
                </div>
              ) : !ratingDetail ? (
                <div className="py-10 text-center space-y-1.5">
                  <p className="text-xs font-black text-gray-900 uppercase tracking-wider">
                    Opinión no disponible
                  </p>
                  <p className="text-xs font-medium text-gray-500">
                    Esta opinión pudo haber sido eliminada.
                  </p>
                </div>
              ) : (
                <>
                  {/* Autor y calificación */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className="w-9 h-9 min-w-[36px] min-h-[36px] aspect-square shrink-0 rounded-full overflow-hidden flex items-center justify-center text-white font-bold text-xs"
                          style={
                            !(ratingDetail.clientPhotoURL || ratingDetail.clientPhotoUrl)
                              ? {
                                  backgroundColor: getGoogleAvatarColor(
                                    ratingDetail.clientPhone || ratingDetail.clientName
                                  )
                                }
                              : undefined
                          }
                        >
                          {ratingDetail.clientPhotoURL || ratingDetail.clientPhotoUrl ? (
                            <img
                              src={ratingDetail.clientPhotoURL || ratingDetail.clientPhotoUrl}
                              alt={ratingDetail.clientName || 'Cliente'}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span>{getClientInitials(ratingDetail.clientName || 'Cliente')}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-black text-gray-900 truncate">
                            {ratingDetail.clientName || 'Cliente'}
                          </p>
                          <p className="text-[10px] font-medium text-gray-400">
                            {ratingDetail.createdAt
                              ? formatRelativeTime(ratingDetail.createdAt)
                              : 'Opinión verificada'}
                          </p>
                        </div>
                      </div>

                      <StarRating rating={ratingDetail.rating || 5} size="sm" showRatingText={false} />
                    </div>

                    {/* Comentario principal de la tienda */}
                    {ratingDetail.comment && (
                      <p className="text-sm font-medium text-gray-800 leading-relaxed">
                        {ratingDetail.comment}
                      </p>
                    )}

                    {/* Foto de la opinión */}
                    {ratingDetail.image && (
                      <img
                        src={ratingDetail.image}
                        alt="Foto de la opinión"
                        className="w-full max-h-52 object-cover rounded-2xl border border-gray-100"
                      />
                    )}

                    {/* Comentarios de productos incluidos en esta calificación (si aplica) */}
                    {productRatings.filter((pr: any) => pr?.comment).length > 0 && (
                      <div className="space-y-2 pt-1">
                        {productRatings
                          .filter((pr: any) => pr?.comment)
                          .map((pr: any, idx: number) => (
                            <div
                              key={pr.productId || idx}
                              className="border border-gray-100 rounded-2xl p-3 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  {pr.productImage && (
                                    <img
                                      src={pr.productImage}
                                      alt={pr.productName || 'Producto'}
                                      className="w-7 h-7 rounded-lg object-cover border border-gray-100 shrink-0"
                                    />
                                  )}
                                  <span className="text-xs font-bold text-gray-900 truncate">
                                    {pr.productName || 'Producto'}
                                  </span>
                                </div>
                                <StarRating rating={pr.rating || 5} size="sm" showRatingText={false} />
                              </div>
                              <p className="text-xs font-medium text-gray-600 leading-relaxed">
                                {pr.comment}
                              </p>
                            </div>
                          ))}
                      </div>
                    )}

                    {/* Barra de Reacciones y contador de respuestas */}
                    <div className="flex items-center gap-4 pt-2 border-t border-gray-100">
                      <button
                        type="button"
                        onClick={handleToggleLikeInModal}
                        className={`inline-flex items-center gap-1.5 py-1 !min-h-0 text-xs font-bold transition-all active:scale-95 ${
                          isLikedByMe ? 'text-rose-600' : 'text-gray-500 hover:text-gray-900'
                        }`}
                      >
                        <Heart
                          size={15}
                          className={isLikedByMe ? 'fill-rose-500 text-rose-500' : 'text-gray-400'}
                        />
                        <span>
                          {likes.length} {likes.length === 1 ? 'reacción' : 'reacciones'}
                        </span>
                      </button>

                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-500">
                        <MessageSquare size={15} className="text-gray-400" />
                        <span>
                          {replies.length} {replies.length === 1 ? 'respuesta' : 'respuestas'}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Lista de Respuestas */}
                  <div className="space-y-2.5 pt-2 border-t border-gray-100">
                    <p className="text-[10px] font-black uppercase tracking-wider text-gray-400">
                      Respuestas
                    </p>

                    {replies.length === 0 ? (
                      <p className="text-xs font-medium text-gray-400 py-2">
                        Aún no hay respuestas. ¡Sé el primero en responder!
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {replies.map((reply: any, idx: number) => {
                          const authorName =
                            reply.userName ||
                            reply.authorName ||
                            (reply.isBusinessReply
                              ? selectedRatingTarget.businessName || 'Tienda'
                              : 'Cliente')
                          const authorPhoto = reply.userPhoto || reply.authorPhoto || ''

                          return (
                            <div
                              key={reply.id || idx}
                              className="flex items-start gap-2.5 py-2 border-b border-gray-100 last:border-b-0"
                            >
                              <div
                                className="w-7 h-7 min-w-[28px] min-h-[28px] aspect-square shrink-0 rounded-full overflow-hidden flex items-center justify-center text-white font-bold text-[10px]"
                                style={
                                  !authorPhoto
                                    ? { backgroundColor: getGoogleAvatarColor(authorName) }
                                    : undefined
                                }
                              >
                                {authorPhoto ? (
                                  <img
                                    src={authorPhoto}
                                    alt={authorName}
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <span>{getClientInitials(authorName)}</span>
                                )}
                              </div>

                              <div className="flex-1 min-w-0">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-xs font-black text-gray-900 truncate">
                                      {authorName}
                                    </span>
                                    {reply.isBusinessReply && (
                                      <span className="px-1.5 py-0.5 rounded-md bg-gray-900 text-white text-[9px] font-black uppercase tracking-wider shrink-0">
                                        Tienda
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-[10px] font-medium text-gray-400 shrink-0">
                                    {reply.createdAt ? formatRelativeTime(reply.createdAt) : ''}
                                  </span>
                                </div>
                                <p className="text-xs font-medium text-gray-700 leading-relaxed mt-0.5">
                                  {reply.comment || reply.text}
                                </p>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Formulario rápido minimalista para responder */}
            {ratingDetail && (
              <form
                onSubmit={handleSendReplyInModal}
                className="border-t border-gray-100 px-4 py-3 flex items-center gap-2 bg-white"
              >
                <input
                  type="text"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder="Escribe una respuesta..."
                  className="flex-1 bg-white border border-gray-200 rounded-2xl px-3.5 py-2 text-xs font-medium text-gray-900 focus:outline-none focus:ring-2 focus:ring-gray-900/10 focus:border-gray-900"
                />
                <button
                  type="submit"
                  disabled={!replyText.trim() || sendingReply}
                  aria-label="Enviar respuesta"
                  className="w-9 h-9 !min-h-0 !min-w-0 p-0 aspect-square shrink-0 rounded-2xl bg-gray-900 hover:bg-black text-white flex items-center justify-center transition-all disabled:opacity-30 active:scale-95"
                >
                  {sendingReply ? (
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <ArrowUp size={15} strokeWidth={2.5} />
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </>,
    document.body
  )
}

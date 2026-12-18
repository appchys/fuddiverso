'use client'

import React, { useEffect, useState } from 'react'

export interface ChatAvatarProps {
  src?: string | null
  name?: string | null
  channel?: 'whatsapp' | 'instagram' | 'checkout'
  size?: 'xs' | 'sm' | 'md' | 'lg'
  showChannelBadge?: boolean
  badgeRingClass?: string
  className?: string
}

const SIZE_CLASSES: Record<
  NonNullable<ChatAvatarProps['size']>,
  {
    box: string
    initials: string
    badge: string
    badgeIcon: string
  }
> = {
  xs: {
    box: 'w-7 h-7',
    initials: 'text-[10px]',
    badge: 'w-3.5 h-3.5 -bottom-0.5 -right-0.5',
    badgeIcon: 'text-[7px]',
  },
  sm: {
    box: 'w-8 h-8',
    initials: 'text-[11px]',
    badge: 'w-3.5 h-3.5 -bottom-0.5 -right-0.5',
    badgeIcon: 'text-[8px]',
  },
  md: {
    box: 'w-9 h-9',
    initials: 'text-xs',
    badge: 'w-4 h-4 -bottom-0.5 -right-0.5',
    badgeIcon: 'text-[8px]',
  },
  lg: {
    box: 'w-12 h-12',
    initials: 'text-base',
    badge: 'w-5 h-5 -bottom-0.5 -right-0.5',
    badgeIcon: 'text-[10px]',
  },
}

function extractInitials(name?: string | null): string {
  const clean = String(name || '').replace(/^@/, '').trim()
  if (!clean || /^[\d\s+\-().]+$/.test(clean)) return ''
  const parts = clean.split(/\s+/).filter(Boolean)
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase()
}

export function ChatAvatar({
  src,
  name,
  channel = 'whatsapp',
  size = 'md',
  showChannelBadge = true,
  badgeRingClass = 'ring-white',
  className = '',
}: ChatAvatarProps) {
  const cleanSrc = typeof src === 'string' && src.trim() ? src.trim() : ''
  const [imgError, setImgError] = useState(false)

  useEffect(() => {
    setImgError(false)
  }, [cleanSrc])

  const isInstagram = channel === 'instagram'
  const isCheckout = channel === 'checkout'
  const s = SIZE_CLASSES[size]
  const initials = extractInitials(name)
  const showImage = Boolean(cleanSrc && !imgError)

  return (
    <div
      className={`relative shrink-0 ${s.box} ${className}`}
      title={isCheckout ? 'En checkout' : isInstagram ? 'Instagram DM' : 'WhatsApp'}
    >
      {showImage ? (
        <img
          src={cleanSrc}
          alt={name || 'Cliente'}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full rounded-full object-cover border border-black/5 bg-slate-100"
        />
      ) : (
        <div
          className={`w-full h-full rounded-full flex items-center justify-center font-black tracking-tight border select-none ${
            s.initials
          } ${
            isCheckout
              ? 'bg-[#C11640]/10 text-[#C11640] border-[#C11640]/20'
              : isInstagram
              ? 'bg-pink-50 text-pink-700 border-pink-200/80'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
          }`}
        >
          {initials ? (
            <span>{initials}</span>
          ) : (
            <i className="bi bi-person-fill text-sm opacity-75"></i>
          )}
        </div>
      )}

      {showChannelBadge && (
        <span
          className={`absolute ${s.badge} rounded-full ring-2 ${badgeRingClass} inline-flex items-center justify-center text-white shadow-2xs ${
            isCheckout
              ? 'bg-[#C11640]'
              : isInstagram
              ? 'bg-gradient-to-tr from-amber-500 via-pink-500 to-purple-600'
              : 'bg-emerald-500'
          }`}
        >
          <i
            className={`bi ${
              isCheckout ? 'bi-cart-fill' : isInstagram ? 'bi-instagram' : 'bi-whatsapp'
            } ${s.badgeIcon} leading-none`}
          ></i>
        </span>
      )}
    </div>
  )
}

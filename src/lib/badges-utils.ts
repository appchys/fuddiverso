import type { FirestoreClient } from '@/lib/database'

export type BadgeIconKey =
  | 'shield'
  | 'camera'
  | 'sparkles'
  | 'flame'
  | 'crown'
  | 'compass'
  | 'star'
  | 'bag'

export interface ClientBadge {
  id: string
  title: string
  description: string
  hint: string
  icon: BadgeIconKey
  accentBg: string
  accentText: string
  unlocked: boolean
  progress: number // 0 - 100
  progressLabel: string
}

export interface ClientProfileStats {
  totalOrders: number
  uniqueStores: number
  ratedOrders: number
  maxItemsInOrder: number
  unlockedBadgesCount: number
  totalBadgesCount: number
}

export function computeClientBadgesAndStats(
  client: FirestoreClient | null,
  orders: any[]
): { badges: ClientBadge[]; stats: ClientProfileStats } {
  const validOrders = (orders || []).filter((o) => o?.status !== 'cancelled')
  const totalOrders = validOrders.length

  const storeIds = new Set<string>()
  let ratedOrders = 0
  let maxItemsInOrder = 0

  for (const order of validOrders) {
    if (order?.businessId) {
      storeIds.add(String(order.businessId))
    }
    if (order?.rating) {
      ratedOrders += 1
    }
    const itemsCount = Array.isArray(order?.items)
      ? order.items.reduce((sum: number, item: any) => sum + (Number(item?.quantity) || 1), 0)
      : 0
    if (itemsCount > maxItemsInOrder) {
      maxItemsInOrder = itemsCount
    }
  }

  const uniqueStores = storeIds.size
  const hasPassword = Boolean(client?.pinHash)
  const hasPhoto = Boolean(client?.photoURL)

  const clampPct = (current: number, target: number) =>
    Math.min(100, Math.round((Math.min(current, target) / target) * 100))

  const badges: ClientBadge[] = [
    {
      id: 'verified_account',
      title: 'Cuenta Verificada',
      description: 'Vinculaste tu número y contraseña en Fuddi.',
      hint: 'Crea tu contraseña vinculada a tu número.',
      icon: 'shield',
      accentBg: '#059669',
      accentText: '#FFFFFF',
      unlocked: hasPassword,
      progress: hasPassword ? 100 : 0,
      progressLabel: hasPassword ? 'Conseguida' : '0/1',
    },
    {
      id: 'profile_photo',
      title: 'Perfil con Estilo',
      description: 'Personalizaste tu perfil con tu propia foto.',
      hint: 'Sube una foto de perfil.',
      icon: 'camera',
      accentBg: '#1A73E8',
      accentText: '#FFFFFF',
      unlocked: hasPhoto,
      progress: hasPhoto ? 100 : 0,
      progressLabel: hasPhoto ? 'Conseguida' : 'Falta foto',
    },
    {
      id: 'first_order',
      title: 'Primer Antojo',
      description: 'Realizaste tu primer pedido en Fuddi.',
      hint: 'Haz tu primer pedido en cualquier tienda.',
      icon: 'sparkles',
      accentBg: '#aa1918',
      accentText: '#FFFFFF',
      unlocked: totalOrders >= 1,
      progress: clampPct(totalOrders, 1),
      progressLabel: `${Math.min(totalOrders, 1)}/1 pedido`,
    },
    {
      id: 'regular_foodie',
      title: 'Cliente Frecuente',
      description: 'Completaste 5 pedidos disfrutando Fuddi.',
      hint: 'Acumula 5 pedidos en Fuddi.',
      icon: 'flame',
      accentBg: '#D97706',
      accentText: '#FFFFFF',
      unlocked: totalOrders >= 5,
      progress: clampPct(totalOrders, 5),
      progressLabel: `${Math.min(totalOrders, 5)}/5 pedidos`,
    },
    {
      id: 'local_explorer',
      title: 'Explorador Local',
      description: 'Probaste el menú de 3 o más tiendas locales.',
      hint: 'Pide en 3 tiendas diferentes.',
      icon: 'compass',
      accentBg: '#00897B',
      accentText: '#FFFFFF',
      unlocked: uniqueStores >= 3,
      progress: clampPct(uniqueStores, 3),
      progressLabel: `${Math.min(uniqueStores, 3)}/3 tiendas`,
    },
    {
      id: 'food_critic',
      title: 'Crítico Gastronómico',
      description: 'Compartiste tu opinión para ayudar a otros.',
      hint: 'Califica al menos 1 pedido entregado.',
      icon: 'star',
      accentBg: '#E37400',
      accentText: '#FFFFFF',
      unlocked: ratedOrders >= 1,
      progress: clampPct(ratedOrders, 1),
      progressLabel: `${Math.min(ratedOrders, 1)}/1 opinión`,
    },
    {
      id: 'big_order',
      title: 'Gran Apetito',
      description: 'Hiciste un pedido con 3 o más productos.',
      hint: 'Pide 3 o más productos en una sola orden.',
      icon: 'bag',
      accentBg: '#8E24AA',
      accentText: '#FFFFFF',
      unlocked: maxItemsInOrder >= 3,
      progress: clampPct(maxItemsInOrder, 3),
      progressLabel: `${Math.min(maxItemsInOrder, 3)}/3 productos`,
    },
    {
      id: 'fuddi_legend',
      title: 'Leyenda Fuddi',
      description: 'Superaste los 15 pedidos apoyando tiendas locales.',
      hint: 'Alcanza 15 pedidos en Fuddi.',
      icon: 'crown',
      accentBg: '#aa1918',
      accentText: '#FFFFFF',
      unlocked: totalOrders >= 15,
      progress: clampPct(totalOrders, 15),
      progressLabel: `${Math.min(totalOrders, 15)}/15 pedidos`,
    },
  ]

  const unlockedBadgesCount = badges.filter((b) => b.unlocked).length

  return {
    badges,
    stats: {
      totalOrders,
      uniqueStores,
      ratedOrders,
      maxItemsInOrder,
      unlockedBadgesCount,
      totalBadgesCount: badges.length,
    },
  }
}

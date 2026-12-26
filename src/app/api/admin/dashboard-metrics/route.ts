import { NextRequest, NextResponse } from 'next/server'
import { Timestamp } from 'firebase-admin/firestore'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'
import { DEFAULT_ADMIN_EMAILS } from '@/lib/admin-auth'
import { VISIT_SOURCE_ORDER, VisitSource, normalizeVisitSource } from '@/lib/visit-source'

export const dynamic = 'force-dynamic'

const ECUADOR_OFFSET_MS = -5 * 60 * 60 * 1000

function getEcuadorDateStr(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + ECUADOR_OFFSET_MS)
  return shifted.toISOString().slice(0, 10)
}

function addDays(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + delta))
  return dt.toISOString().slice(0, 10)
}

function ecuadorDayStartUtc(dateStr: string): Date {
  // 00:00:00 en Ecuador (UTC-5) = 05:00:00 UTC
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 5, 0, 0, 0))
}

function ecuadorDayEndUtc(dateStr: string): Date {
  // 23:59:59.999 en Ecuador (UTC-5) = día siguiente 04:59:59.999 UTC
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + 1, 4, 59, 59, 999))
}

function parseFirestoreDate(raw: any): Date | null {
  if (!raw) return null
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw
  if (typeof raw?.toDate === 'function') {
    const d = raw.toDate()
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null
  }
  if (typeof raw?.seconds === 'number') {
    return new Date(raw.seconds * 1000)
  }
  if (typeof raw === 'string' || typeof raw === 'number') {
    const d = new Date(raw)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return null
}

function emptySourceCounts(): Record<VisitSource, number> {
  return {
    instagram: 0,
    whatsapp: 0,
    google_maps: 0,
    facebook: 0,
    tiktok: 0,
    google_search: 0,
    fuddi: 0,
    direct: 0,
    other: 0,
  }
}

function isValidDateStr(s: string | null): s is string {
  return Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s))
}

export async function GET(req: NextRequest) {
  try {
    const adminAuth = ensureAdminAuth()
    const adminDb = ensureAdminDb()
    if (!adminAuth || !adminDb) {
      return NextResponse.json({ error: 'Firebase Admin no disponible' }, { status: 500 })
    }

    // 1. Verificar autenticación de administrador
    const authHeader = req.headers.get('authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    if (!token) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
    }

    const decoded = await adminAuth.verifyIdToken(token)
    const email = String(decoded?.email || '').trim().toLowerCase()
    const envList = String(process.env.FUDDI_ADMIN_INBOX_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
    const allowList = envList.length > 0 ? envList : DEFAULT_ADMIN_EMAILS
    if (!email || !allowList.includes(email)) {
      return NextResponse.json({ error: 'Acceso denegado' }, { status: 403 })
    }

    // 2. Resolver rango de fechas (default: últimos 30 días incluyendo hoy)
    const todayStr = getEcuadorDateStr()
    const { searchParams } = new URL(req.url)
    const rawStart = searchParams.get('start')
    const rawEnd = searchParams.get('end')

    let endStr = isValidDateStr(rawEnd) ? rawEnd : todayStr
    let startStr = isValidDateStr(rawStart) ? rawStart : addDays(endStr, -29)

    if (startStr > endStr) {
      const tmp = startStr
      startStr = endStr
      endStr = tmp
    }

    // Construir lista de días (máximo 180 días)
    const daysList: string[] = []
    let cursor = startStr
    while (cursor <= endStr && daysList.length < 180) {
      daysList.push(cursor)
      cursor = addDays(cursor, 1)
    }
    if (daysList.length > 0) {
      endStr = daysList[daysList.length - 1]
    }

    const startUtc = ecuadorDayStartUtc(startStr)
    const endUtc = ecuadorDayEndUtc(endStr)
    const includesToday = todayStr >= startStr && todayStr <= endStr

    // 3. Consultas ligeras en paralelo
    const [businessesSnap, preProfilesSnap, ordersSnap, todayOrdersSnap, telegramSnap] = await Promise.all([
      adminDb
        .collection('businesses')
        .select('name', 'username', 'image', 'isHidden', 'businessType')
        .get(),
      adminDb
        .collection('restaurantPreProfiles')
        .select('name', 'slug', 'image', 'published')
        .get()
        .catch(() => null),
      adminDb
        .collection('orders')
        .where('createdAt', '>=', Timestamp.fromDate(startUtc))
        .where('createdAt', '<=', Timestamp.fromDate(endUtc))
        .select('businessId', 'total', 'createdAt', 'createdByAdmin', 'status', 'items')
        .get(),
      includesToday
        ? Promise.resolve(null)
        : adminDb
            .collection('orders')
            .where('createdAt', '>=', Timestamp.fromDate(ecuadorDayStartUtc(todayStr)))
            .where('createdAt', '<=', Timestamp.fromDate(ecuadorDayEndUtc(todayStr)))
            .select('total', 'status')
            .get(),
      adminDb
        .collection('clients')
        .orderBy('lastTelegramLinkDate', 'desc')
        .limit(150)
        .select('nombres', 'celular', 'lastTelegramLinkDate')
        .get()
        .catch(() => null),
    ])

    // Mapear negocios y pre-perfiles
    const businessMap = new Map<
      string,
      { id: string; name: string; username: string; image: string | null; isHidden: boolean; businessType?: string; isPreProfile?: boolean }
    >()
    businessesSnap.forEach((d) => {
      const data = d.data() || {}
      if (!data.name) return
      businessMap.set(d.id, {
        id: d.id,
        name: String(data.name),
        username: String(data.username || ''),
        image: data.image || null,
        isHidden: Boolean(data.isHidden),
        businessType: data.businessType,
        isPreProfile: false,
      })
    })

    const preProfileMap = new Map<
      string,
      { id: string; name: string; username: string; image: string | null }
    >()
    if (preProfilesSnap) {
      preProfilesSnap.forEach((d) => {
        const data = d.data() || {}
        if (!data.name) return
        preProfileMap.set(d.id, {
          id: d.id,
          name: String(data.name),
          username: String(data.slug || ''),
          image: data.image || null,
        })
      })
    }

    // 4. Consultar visitas diarias del rango (collectionGroup con fallback por negocio)
    interface RawDailyDoc {
      businessId: string
      date: string
      count: number
      sources?: Record<string, number>
    }
    const rawDailyVisits: RawDailyDoc[] = []

    const pushDailyDoc = (docSnap: FirebaseFirestore.QueryDocumentSnapshot, fallbackBusinessId?: string) => {
      const data = docSnap.data() || {}
      const bizId = fallbackBusinessId || docSnap.ref.parent.parent?.id
      if (!bizId) return
      const dateVal = String(data.date || docSnap.id || '')
      if (!dateVal || dateVal < startStr || dateVal > endStr) return
      const count = typeof data.count === 'number' ? data.count : parseInt(String(data.count || 0), 10) || 0
      if (count <= 0) return
      const sources = data.sources && typeof data.sources === 'object' ? data.sources : undefined
      rawDailyVisits.push({ businessId: bizId, date: dateVal, count, sources })
    }

    try {
      const cgSnap = await adminDb
        .collectionGroup('daily')
        .where('date', '>=', startStr)
        .where('date', '<=', endStr)
        .get()
      cgSnap.forEach((docSnap) => pushDailyDoc(docSnap))
    } catch (cgErr: any) {
      // Fallback seguro si no existe índice de collectionGroup para 'daily.date'.
      // Usamos listDocuments() de 'visits' para incluir tanto tiendas como pre-perfiles con tráfico sin consultar IDs vacíos.
      const visitDocRefs = await adminDb.collection('visits').listDocuments().catch(() => [])
      const targetIdsSet = new Set<string>(visitDocRefs.map((r) => r.id))
      if (targetIdsSet.size === 0) {
        businessMap.forEach((_, id) => targetIdsSet.add(id))
        preProfileMap.forEach((_, id) => targetIdsSet.add(id))
      }
      const targetIds = Array.from(targetIdsSet)
      const BATCH_SIZE = 25
      for (let i = 0; i < targetIds.length; i += BATCH_SIZE) {
        const chunk = targetIds.slice(i, i + BATCH_SIZE)
        const snaps = await Promise.all(
          chunk.map((bizId) =>
            adminDb
              .collection('visits')
              .doc(bizId)
              .collection('daily')
              .where('date', '>=', startStr)
              .where('date', '<=', endStr)
              .get()
              .catch(() => null)
          )
        )
        snaps.forEach((snap, idx) => {
          if (!snap) return
          const bizId = chunk[idx]
          snap.forEach((docSnap) => pushDailyDoc(docSnap, bizId))
        })
      }
    }

    // 5. Agregar órdenes por día y por tienda
    const dailyMap = new Map<
      string,
      {
        date: string
        label: string
        manualOrders: number
        clientOrders: number
        orders: number
        revenue: number
        commission: number
        visits: number
        telegramLinks: number
        sources: Record<VisitSource, number>
      }
    >()

    for (const day of daysList) {
      const [, mm, dd] = day.split('-')
      dailyMap.set(day, {
        date: day,
        label: `${dd}/${mm}`,
        manualOrders: 0,
        clientOrders: 0,
        orders: 0,
        revenue: 0,
        commission: 0,
        visits: 0,
        telegramLinks: 0,
        sources: emptySourceCounts(),
      })
    }

    const ordersByBusiness = new Map<string, { orders: number; revenue: number }>()
    let totalOrdersPeriod = 0
    let totalRevenuePeriod = 0
    let totalCommissionPeriod = 0
    let ordersToday = 0
    let revenueToday = 0

    ordersSnap.forEach((docSnap) => {
      const data = docSnap.data() || {}
      const total = typeof data.total === 'number' ? data.total : 0
      const createdAt = parseFirestoreDate(data.createdAt)
      if (!createdAt) return
      const dayStr = getEcuadorDateStr(createdAt)
      const entry = dailyMap.get(dayStr)
      if (!entry) return

      const isManual = Boolean(data.createdByAdmin)
      entry.orders += 1
      if (isManual) entry.manualOrders += 1
      else entry.clientOrders += 1
      entry.revenue += total

      let orderCommission = 0
      if (Array.isArray(data.items)) {
        for (const item of data.items) {
          const qty = typeof item?.quantity === 'number' ? item.quantity : 1
          const comm = typeof item?.commission === 'number' ? item.commission : 0
          orderCommission += comm * qty
        }
      }
      entry.commission += orderCommission

      totalOrdersPeriod += 1
      totalRevenuePeriod += total
      totalCommissionPeriod += orderCommission

      if (dayStr === todayStr) {
        ordersToday += 1
        revenueToday += total
      }

      if (data.businessId) {
        const bizOrders = ordersByBusiness.get(data.businessId) || { orders: 0, revenue: 0 }
        bizOrders.orders += 1
        bizOrders.revenue += total
        ordersByBusiness.set(data.businessId, bizOrders)
      }
    })

    if (!includesToday && todayOrdersSnap) {
      todayOrdersSnap.forEach((d) => {
        const data = d.data() || {}
        ordersToday += 1
        revenueToday += typeof data.total === 'number' ? data.total : 0
      })
    }

    // 6. Agregar visitas por tienda, día y origen
    const globalSources = emptySourceCounts()
    let totalVisitsPeriod = 0
    let trackedVisitsPeriod = 0
    let visitsToday = 0

    const storeVisitsMap = new Map<
      string,
      {
        businessId: string
        businessName: string
        username: string
        image: string | null
        isPreProfile: boolean
        totalVisits: number
        trackedVisits: number
        untrackedVisits: number
        sources: Record<VisitSource, number>
        daily: Array<{ date: string; label: string; visits: number }>
      }
    >()

    const storeDailyIndex = new Map<string, Map<string, number>>()

    for (const row of rawDailyVisits) {
      const biz = businessMap.get(row.businessId)
      const preProfile = !biz ? preProfileMap.get(row.businessId) : undefined
      totalVisitsPeriod += row.count
      if (row.date === todayStr) {
        visitsToday += row.count
      }

      const dayEntry = dailyMap.get(row.date)
      if (dayEntry) {
        dayEntry.visits += row.count
      }

      let storeEntry = storeVisitsMap.get(row.businessId)
      if (!storeEntry) {
        storeEntry = {
          businessId: row.businessId,
          businessName: biz?.name || preProfile?.name || row.businessId,
          username: biz?.username || preProfile?.username || '',
          image: biz?.image || preProfile?.image || null,
          isPreProfile: Boolean(!biz && preProfile),
          totalVisits: 0,
          trackedVisits: 0,
          untrackedVisits: 0,
          sources: emptySourceCounts(),
          daily: [],
        }
        storeVisitsMap.set(row.businessId, storeEntry)
      }
      storeEntry.totalVisits += row.count

      let bizDays = storeDailyIndex.get(row.businessId)
      if (!bizDays) {
        bizDays = new Map<string, number>()
        storeDailyIndex.set(row.businessId, bizDays)
      }
      bizDays.set(row.date, (bizDays.get(row.date) || 0) + row.count)

      let rowTracked = 0
      if (row.sources) {
        for (const [rawKey, rawVal] of Object.entries(row.sources)) {
          const val = typeof rawVal === 'number' ? rawVal : parseInt(String(rawVal || 0), 10) || 0
          if (val <= 0) continue
          const srcKey = normalizeVisitSource(rawKey) || 'other'
          globalSources[srcKey] += val
          storeEntry.sources[srcKey] += val
          if (dayEntry) {
            dayEntry.sources[srcKey] += val
          }
          rowTracked += val
        }
      }

      const effectiveTracked = Math.min(rowTracked, row.count)
      storeEntry.trackedVisits += effectiveTracked
      storeEntry.untrackedVisits += Math.max(0, row.count - effectiveTracked)
      trackedVisitsPeriod += effectiveTracked
    }

    // Construir lista ordenada de tiendas con visitas y pedidos
    const storeVisits = Array.from(storeVisitsMap.values())
      .map((item) => {
        const ord = ordersByBusiness.get(item.businessId) || { orders: 0, revenue: 0 }
        const conversionRate = item.totalVisits > 0 ? Number(((ord.orders / item.totalVisits) * 100).toFixed(1)) : 0
        const bizDays = storeDailyIndex.get(item.businessId)
        const daily = daysList.map((d) => {
          const [, mm, dd] = d.split('-')
          return {
            date: d,
            label: `${dd}/${mm}`,
            visits: bizDays?.get(d) || 0,
          }
        })
        return {
          ...item,
          ordersCount: ord.orders,
          revenue: Number(ord.revenue.toFixed(2)),
          conversionRate,
          daily,
        }
      })
      .sort((a, b) => b.totalVisits - a.totalVisits)

    const untrackedVisitsPeriod = Math.max(0, totalVisitsPeriod - trackedVisitsPeriod)

    const sourceBreakdown = VISIT_SOURCE_ORDER.map((key) => {
      const count = globalSources[key] || 0
      const shareOfTracked = trackedVisitsPeriod > 0 ? Number(((count / trackedVisitsPeriod) * 100).toFixed(1)) : 0
      const shareOfTotal = totalVisitsPeriod > 0 ? Number(((count / totalVisitsPeriod) * 100).toFixed(1)) : 0
      return {
        source: key,
        count,
        shareOfTracked,
        shareOfTotal,
      }
    })

    // 7. Procesar vinculaciones de Telegram
    const recentTelegramClients: Array<{ name: string; phone: string; date: string }> = []
    let totalTelegramInPeriod = 0
    if (telegramSnap) {
      telegramSnap.forEach((d) => {
        const data = d.data() || {}
        const dt = parseFirestoreDate(data.lastTelegramLinkDate)
        if (!dt) return
        const dayStr = getEcuadorDateStr(dt)
        const dayEntry = dailyMap.get(dayStr)
        if (dayEntry) {
          dayEntry.telegramLinks += 1
          totalTelegramInPeriod += 1
        }
        if (recentTelegramClients.length < 8) {
          recentTelegramClients.push({
            name: String(data.nombres || 'Usuario'),
            phone: String(data.celular || ''),
            date: dt.toISOString(),
          })
        }
      })
    }

    const dailySeries = daysList.map((d) => {
      const row = dailyMap.get(d)!
      return {
        date: row.date,
        label: row.label,
        manualOrders: row.manualOrders,
        clientOrders: row.clientOrders,
        orders: row.orders,
        revenue: Number(row.revenue.toFixed(2)),
        commission: Number(row.commission.toFixed(2)),
        visits: row.visits,
        telegramLinks: row.telegramLinks,
        instagram: row.sources.instagram,
        whatsapp: row.sources.whatsapp,
        google_maps: row.sources.google_maps,
        facebook: row.sources.facebook,
        tiktok: row.sources.tiktok,
        google_search: row.sources.google_search,
        fuddi: row.sources.fuddi,
        direct: row.sources.direct,
        other: row.sources.other,
      }
    })

    const activeStoresCount = Array.from(businessMap.values()).filter((b) => !b.isHidden).length
    const storesWithTraffic = storeVisits.length
    const conversionRatePeriod =
      totalVisitsPeriod > 0 ? Number(((totalOrdersPeriod / totalVisitsPeriod) * 100).toFixed(1)) : 0

    return NextResponse.json({
      range: { start: startStr, end: endStr, days: daysList.length },
      kpis: {
        totalVisitsPeriod,
        trackedVisitsPeriod,
        untrackedVisitsPeriod,
        visitsToday,
        totalOrdersPeriod,
        ordersToday,
        totalRevenuePeriod: Number(totalRevenuePeriod.toFixed(2)),
        revenueToday: Number(revenueToday.toFixed(2)),
        totalCommissionPeriod: Number(totalCommissionPeriod.toFixed(2)),
        activeStores: activeStoresCount,
        totalStores: businessMap.size,
        storesWithTraffic,
        conversionRatePeriod,
        totalTelegramInPeriod,
      },
      sourceBreakdown,
      storeVisits,
      dailySeries,
      recentTelegramClients,
    })
  } catch (error: any) {
    console.error('[API /api/admin/dashboard-metrics] Error:', error)
    return NextResponse.json(
      { error: error?.message || 'Error al cargar métricas del dashboard' },
      { status: 500 }
    )
  }
}

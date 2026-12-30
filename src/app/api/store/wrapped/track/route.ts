import { NextRequest, NextResponse } from 'next/server'
import { Timestamp } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { normalizeEcuadorianPhone } from '@/lib/validation'
import { isExcludedClientName } from '@/lib/top-clients'
import {
  getWrappedYear,
  isValidWrappedSlideKind,
  type WrappedEntrySource,
  type WrappedSlideKind,
} from '@/lib/store-wrapped'
import { sanitizePhoneInput } from '@/lib/store-wrapped-server'

export const dynamic = 'force-dynamic'

const VIEWS_COLLECTION = 'storeWrappedViews'
const VIEW_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/
const ECUADOR_OFFSET_MS = -5 * 60 * 60 * 1000
const MAX_DURATION_MS = 1800000 // 30 minutos

function getEcuadorDateStr(nowMs: number = Date.now()): string {
  return new Date(nowMs + ECUADOR_OFFSET_MS).toISOString().slice(0, 10)
}

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  const num = Number(raw)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, maxLen)
}

function cleanName(raw: unknown): string | null {
  const cleaned = cleanText(raw, 120)
  if (!cleaned) return null
  if (isExcludedClientName(cleaned)) return null
  return cleaned
}

export async function POST(req: NextRequest) {
  try {
    const adminDb = ensureAdminDb()
    if (!adminDb) {
      return NextResponse.json(
        { ok: false, error: 'Servicio no disponible' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const rawText = await req.text()
    if (!rawText) {
      return NextResponse.json(
        { ok: false, error: 'Payload vacío' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    let body: Record<string, unknown> | null = null
    try {
      body = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      return NextResponse.json(
        { ok: false, error: 'JSON inválido' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const viewId = cleanText(body?.viewId, 64)
    if (!VIEW_ID_REGEX.test(viewId)) {
      return NextResponse.json(
        { ok: false, error: 'viewId inválido' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const businessId = cleanText(body?.businessId, 100)
    if (!businessId) {
      return NextResponse.json(
        { ok: false, error: 'businessId requerido' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const currentSlideKey = body?.currentSlideKey
    const maxSlideKey = body?.maxSlideKey
    if (!isValidWrappedSlideKind(currentSlideKey) || !isValidWrappedSlideKind(maxSlideKey)) {
      return NextResponse.json(
        { ok: false, error: 'slideKey inválido' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const incomingCurrentIdx = clampInt(body?.currentSlideIndex, 0, 15, 0)
    const incomingMaxIdx = clampInt(body?.maxSlideIndex, 0, 15, incomingCurrentIdx)
    const incomingTotalSlides = clampInt(body?.totalSlides, 1, 15, 6)
    const incomingDurationMs = clampInt(body?.durationMs, 0, MAX_DURATION_MS, 0)

    const incomingVisited: WrappedSlideKind[] = []
    if (Array.isArray(body?.visitedSlides)) {
      for (let i = 0; i < body.visitedSlides.length && i < 15; i++) {
        const s = body.visitedSlides[i]
        if (isValidWrappedSlideKind(s)) {
          incomingVisited.push(s)
        }
      }
    }

    const rawEntrySource = cleanText(body?.entrySource, 20)
    const entrySource: WrappedEntrySource =
      rawEntrySource === 'direct_link' ? 'direct_link' : 'banner'
    const visitorId = cleanText(body?.visitorId, 80) || null
    const businessUsername = cleanText(body?.businessUsername, 100) || null
    const businessName = cleanText(body?.businessName, 140) || null

    const incomingClientId = cleanText(body?.clientId, 120) || null
    const incomingRawPhone = sanitizePhoneInput(body?.phone)
    const incomingNormPhone = incomingRawPhone ? normalizeEcuadorianPhone(incomingRawPhone) : ''
    const incomingPhone = incomingNormPhone || incomingRawPhone || null
    const incomingClientName = cleanName(body?.clientName)
    const incomingIsLoggedIn = Boolean(
      body?.isLoggedIn || incomingClientId || incomingPhone
    )
    const incomingHasPersonalData = Boolean(body?.hasPersonalData)
    const incomingOrdersCountRaw = Number(body?.personalOrdersCount)
    const incomingOrdersCount =
      Number.isFinite(incomingOrdersCountRaw) && incomingOrdersCountRaw >= 0
        ? Math.min(10000, Math.round(incomingOrdersCountRaw))
        : null

    const year = clampInt(body?.year, 2020, 2100, getWrappedYear())

    const docRef = adminDb.collection(VIEWS_COLLECTION).doc(viewId)
    const existingSnap = await docRef.get()
    const existing = (existingSnap.exists ? existingSnap.data() || {} : {}) as Record<
      string,
      unknown
    >

    let resolvedClientId =
      incomingClientId || (typeof existing.clientId === 'string' ? existing.clientId : null)
    let resolvedClientPhone =
      incomingPhone || (typeof existing.clientPhone === 'string' ? existing.clientPhone : null)
    let resolvedClientName =
      cleanName(existing.clientName) || incomingClientName || null

    // Completar nombre/teléfono/ID desde `clients` si el usuario está loggeado y falta info
    if ((resolvedClientId || resolvedClientPhone) && (!resolvedClientName || !resolvedClientPhone || !resolvedClientId)) {
      if (resolvedClientId) {
        try {
          const clientSnap = await adminDb.collection('clients').doc(resolvedClientId).get()
          if (clientSnap.exists) {
            const cData = clientSnap.data() || {}
            if (!resolvedClientName) {
              resolvedClientName = cleanName(cData.nombres)
            }
            if (!resolvedClientPhone) {
              const cp = sanitizePhoneInput(cData.celular)
              const np = cp ? normalizeEcuadorianPhone(cp) : ''
              resolvedClientPhone = np || cp || null
            }
          }
        } catch (err) {
          console.warn('[wrapped/track] Error leyendo cliente por ID:', err)
        }
      }

      if (resolvedClientPhone && (!resolvedClientName || !resolvedClientId)) {
        try {
          const clientQuery = await adminDb
            .collection('clients')
            .where('celular', '==', resolvedClientPhone)
            .limit(1)
            .get()
          if (!clientQuery.empty) {
            const docSnap = clientQuery.docs[0]
            const cData = docSnap.data() || {}
            if (!resolvedClientId) resolvedClientId = docSnap.id
            if (!resolvedClientName) {
              resolvedClientName = cleanName(cData.nombres)
            }
          }
        } catch (err) {
          console.warn('[wrapped/track] Error buscando cliente por celular:', err)
        }
      }
    }

    const isLoggedIn = Boolean(
      existing.isLoggedIn || incomingIsLoggedIn || resolvedClientId || resolvedClientPhone
    )
    const effectiveVisitorId =
      visitorId || (typeof existing.visitorId === 'string' ? existing.visitorId : null)

    const viewerKey = resolvedClientId
      ? `client:${resolvedClientId}`
      : resolvedClientPhone
      ? `phone:${resolvedClientPhone}`
      : `guest:${effectiveVisitorId || viewId}`

    // Unión deduplicada de diapositivas visitadas
    const visitedSet = new Set<WrappedSlideKind>()
    if (Array.isArray(existing.visitedSlides)) {
      for (let i = 0; i < existing.visitedSlides.length; i++) {
        const s = existing.visitedSlides[i]
        if (isValidWrappedSlideKind(s)) visitedSet.add(s)
      }
    }
    for (let i = 0; i < incomingVisited.length; i++) {
      visitedSet.add(incomingVisited[i])
    }
    visitedSet.add(currentSlideKey)
    visitedSet.add(maxSlideKey)
    const visitedUnion = Array.from(visitedSet)

    // Avance monotónico
    const existingMaxIdx =
      typeof existing.maxSlideIndex === 'number' && Number.isFinite(existing.maxSlideIndex)
        ? existing.maxSlideIndex
        : -1
    const existingMaxKey = isValidWrappedSlideKind(existing.maxSlideKey)
      ? existing.maxSlideKey
      : null

    let mergedMaxIdx = existingMaxIdx
    let mergedMaxKey: WrappedSlideKind = existingMaxKey || maxSlideKey
    if (incomingMaxIdx > existingMaxIdx) {
      mergedMaxIdx = incomingMaxIdx
      mergedMaxKey = maxSlideKey
    } else if (incomingMaxIdx === existingMaxIdx) {
      if (
        !existingMaxKey ||
        (existingMaxKey === 'guest_cta' && maxSlideKey === 'cover') ||
        ((existingMaxKey === 'empty_personal' || existingMaxKey === 'guest_cta') &&
          maxSlideKey === 'personal_summary')
      ) {
        mergedMaxKey = maxSlideKey
      }
    }
    if (mergedMaxIdx < 0) mergedMaxIdx = 0

    const existingTotalSlides =
      typeof existing.totalSlides === 'number' && Number.isFinite(existing.totalSlides)
        ? existing.totalSlides
        : 1
    const mergedTotalSlides = Math.max(existingTotalSlides, incomingTotalSlides, mergedMaxIdx + 1)

    const existingDurationMs =
      typeof existing.durationMs === 'number' && Number.isFinite(existing.durationMs)
        ? existing.durationMs
        : 0
    const mergedDurationMs = Math.max(existingDurationMs, incomingDurationMs)

    const existingOrdersCount =
      typeof existing.personalOrdersCount === 'number' &&
      Number.isFinite(existing.personalOrdersCount)
        ? existing.personalOrdersCount
        : null
    const mergedOrdersCount =
      existingOrdersCount !== null && incomingOrdersCount !== null
        ? Math.max(existingOrdersCount, incomingOrdersCount)
        : incomingOrdersCount !== null
        ? incomingOrdersCount
        : existingOrdersCount

    const completed = Boolean(
      existing.completed || body?.completed || visitedUnion.indexOf('poster') !== -1
    )

    const nowTs = Timestamp.now()
    const mergedDoc: Record<string, unknown> = {
      viewId,
      businessId,
      businessName:
        businessName ||
        (typeof existing.businessName === 'string' ? existing.businessName : null),
      businessUsername:
        businessUsername ||
        (typeof existing.businessUsername === 'string' ? existing.businessUsername : null),
      year: typeof existing.year === 'number' ? existing.year : year,
      dateStr:
        typeof existing.dateStr === 'string' && existing.dateStr
          ? existing.dateStr
          : getEcuadorDateStr(Date.now()),
      entrySource:
        existing.entrySource === 'direct_link' || existing.entrySource === 'banner'
          ? existing.entrySource
          : entrySource,
      visitorId: effectiveVisitorId,
      viewerKey,
      isLoggedIn,
      clientId: resolvedClientId,
      clientName: resolvedClientName,
      clientPhone: resolvedClientPhone,
      hasPersonalData: Boolean(existing.hasPersonalData || incomingHasPersonalData),
      personalOrdersCount: mergedOrdersCount,
      currentSlideKey,
      currentSlideIndex: incomingCurrentIdx,
      maxSlideIndex: mergedMaxIdx,
      maxSlideNumber: mergedMaxIdx + 1,
      maxSlideKey: mergedMaxKey,
      totalSlides: mergedTotalSlides,
      visitedSlides: visitedUnion,
      completed,
      shared: Boolean(existing.shared || body?.shared),
      downloadedPoster: Boolean(existing.downloadedPoster || body?.downloadedPoster),
      loginClicked: Boolean(existing.loginClicked || body?.loginClicked),
      durationMs: mergedDurationMs,
      startedAt: existing.startedAt || nowTs,
      lastSeenAt: nowTs,
    }

    await docRef.set(mergedDoc, { merge: true })

    return NextResponse.json(
      { ok: true },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    console.error('[API /api/store/wrapped/track] Error:', error)
    return NextResponse.json(
      { ok: false, error: 'Error registrando visualización' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }
}

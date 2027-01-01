import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { normalizeEcuadorianPhone, validateEcuadorianPhone } from '@/lib/validation'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const IP_RATE_LIMIT_MAX = 30
const IP_RATE_LIMIT_WINDOW_MS = 60_000
const ipLookupHistory = new Map<string, number[]>()

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return (req.headers.get('x-real-ip') || 'unknown').trim()
}

function isIpRateLimited(ip: string): boolean {
  const now = Date.now()
  if (ipLookupHistory.size > 1000) {
    for (const [key, list] of ipLookupHistory.entries()) {
      const recent = list.filter((ts) => now - ts < IP_RATE_LIMIT_WINDOW_MS)
      if (recent.length === 0) ipLookupHistory.delete(key)
      else ipLookupHistory.set(key, recent)
    }
  }
  const prev = (ipLookupHistory.get(ip) || []).filter((ts) => now - ts < IP_RATE_LIMIT_WINDOW_MS)
  if (prev.length >= IP_RATE_LIMIT_MAX) {
    ipLookupHistory.set(ip, prev)
    return true
  }
  prev.push(now)
  ipLookupHistory.set(ip, prev)
  return false
}

function buildPhoneSearchVariants(p: string): string[] {
  const clean = p.replace(/[\s\-\(\)]/g, '')
  const variants = new Set<string>()
  if (!clean) return []

  variants.add(clean)

  if (clean.startsWith('+593')) {
    variants.add('0' + clean.substring(4))
    variants.add(clean.substring(4))
  } else if (clean.startsWith('593')) {
    variants.add('0' + clean.substring(3))
    variants.add(clean.substring(3))
  } else if (clean.startsWith('0') && clean.length === 10) {
    variants.add('+593' + clean.substring(1))
    variants.add('593' + clean.substring(1))
    variants.add(clean.substring(1))
    variants.add(`${clean.slice(0, 3)} ${clean.slice(3, 6)} ${clean.slice(6)}`)
  } else if (clean.startsWith('9') && clean.length === 9) {
    variants.add('0' + clean)
    variants.add('+593' + clean)
    variants.add('593' + clean)
  }

  return Array.from(variants).filter(Boolean).slice(0, 10)
}

function serializeTimestampLike(value: any): string | undefined {
  if (!value) return undefined
  if (typeof value === 'string') return value
  if (typeof value?.toDate === 'function') {
    const dt = value.toDate()
    return dt instanceof Date && !Number.isNaN(dt.getTime()) ? dt.toISOString() : undefined
  }
  if (typeof value?.seconds === 'number') {
    return new Date(value.seconds * 1000).toISOString()
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString()
  }
  return undefined
}

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req)
    if (isIpRateLimited(ip)) {
      return NextResponse.json(
        { ok: false, error: 'Demasiadas solicitudes. Intenta en unos segundos.' },
        { status: 429 }
      )
    }

    const body = await req.json().catch(() => ({}))
    const rawPhone = String(body?.phone || '').trim()
    const normalized = normalizeEcuadorianPhone(rawPhone)
    if (!validateEcuadorianPhone(normalized)) {
      return NextResponse.json(
        { ok: false, error: 'Número de celular inválido' },
        { status: 400 }
      )
    }

    const db = ensureAdminDb()
    if (!db) {
      return NextResponse.json(
        { ok: false, error: 'Servicio de base de datos no disponible' },
        { status: 503 }
      )
    }

    const variants = buildPhoneSearchVariants(normalized)
    if (variants.length === 0) {
      return NextResponse.json({ ok: true, found: false, client: null })
    }

    const [primarySnap, additionalSnap] = await Promise.all([
      db.collection('clients').where('celular', 'in', variants).limit(1).get(),
      db.collection('clients').where('additionalPhones', 'array-contains-any', variants).limit(1).get(),
    ])

    const matchedDoc = !primarySnap.empty
      ? primarySnap.docs[0]
      : !additionalSnap.empty
        ? additionalSnap.docs[0]
        : null

    if (!matchedDoc) {
      return NextResponse.json({ ok: true, found: false, client: null })
    }

    const data = (matchedDoc.data() || {}) as Record<string, any>
    const client = {
      id: matchedDoc.id,
      nombres: data.nombres || '',
      celular: data.celular || normalized,
      additionalPhones: Array.isArray(data.additionalPhones)
        ? Array.from(
            new Set(
              data.additionalPhones
                .map((p: unknown) => String(p || '').trim())
                .filter(Boolean)
            )
          )
        : [],
      phoneHistory: Array.isArray(data.phoneHistory)
        ? data.phoneHistory.filter((item: any) => item && typeof item === 'object')
        : [],
      email: data.email || '',
      photoURL: data.photoURL || '',
      fecha_de_registro: data.fecha_de_registro || new Date().toISOString(),
      pinHash: data.pinHash || null,
      notas: data.notas || '',
      telegramChatId: data.telegramChatId || undefined,
      sessionVersion: typeof data.sessionVersion === 'number' ? data.sessionVersion : 0,
      forceLogoutAt: serializeTimestampLike(data.forceLogoutAt),
    }

    return NextResponse.json({ ok: true, found: true, client })
  } catch (err: any) {
    console.error('[client-auth/lookup] Error buscando cliente:', err)
    return NextResponse.json(
      { ok: false, error: err?.message || 'Error interno al buscar cliente' },
      { status: 500 }
    )
  }
}

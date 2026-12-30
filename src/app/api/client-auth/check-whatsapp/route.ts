import { NextRequest, NextResponse } from 'next/server'
import { normalizeEcuadorianPhone, validateEcuadorianPhone } from '@/lib/validation'
import {
  ADMIN_WHATSAPP_SESSION_ID,
  getWhatsAppBaileysManager,
} from '@/lib/whatsapp-baileys-manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 15

const WORKER_URL = (process.env.WHATSAPP_WORKER_URL || '').trim().replace(/\/+$/, '')
const WORKER_SECRET = (process.env.WHATSAPP_WORKER_SECRET || '').trim()

const IP_RATE_LIMIT_MAX = 20
const IP_RATE_LIMIT_WINDOW_MS = 60_000
const ipCheckHistory = new Map<string, number[]>()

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
  if (ipCheckHistory.size > 1000) {
    for (const [key, list] of ipCheckHistory.entries()) {
      const recent = list.filter((ts) => now - ts < IP_RATE_LIMIT_WINDOW_MS)
      if (recent.length === 0) ipCheckHistory.delete(key)
      else ipCheckHistory.set(key, recent)
    }
  }
  const prev = (ipCheckHistory.get(ip) || []).filter((ts) => now - ts < IP_RATE_LIMIT_WINDOW_MS)
  if (prev.length >= IP_RATE_LIMIT_MAX) {
    ipCheckHistory.set(ip, prev)
    return true
  }
  prev.push(now)
  ipCheckHistory.set(ip, prev)
  return false
}

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req)
    if (isIpRateLimited(ip)) {
      // Fail-open para no bloquear clientes detrás de NAT compartido
      return NextResponse.json({ ok: false, checked: false, exists: null }, { status: 200 })
    }

    const body = await req.json().catch(() => ({}))
    const rawPhone = String(body?.phone || '').trim()
    const businessId = String(body?.businessId || '').trim()

    const normalized = normalizeEcuadorianPhone(rawPhone)
    if (!validateEcuadorianPhone(normalized)) {
      return NextResponse.json(
        { ok: false, checked: false, exists: null, error: 'Número de celular inválido' },
        { status: 400 }
      )
    }

    const targetBusinessId = businessId || ADMIN_WHATSAPP_SESSION_ID

    if (WORKER_URL) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 6000)
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        }
        if (WORKER_SECRET) {
          headers['x-worker-secret'] = WORKER_SECRET
        }

        const res = await fetch(`${WORKER_URL}/bridge`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'check-whatsapp',
            businessId: targetBusinessId,
            phone: normalized,
          }),
          cache: 'no-store',
          signal: controller.signal,
        })

        if (!res.ok) {
          return NextResponse.json({ ok: false, checked: false, exists: null }, { status: 200 })
        }

        const data = await res.json().catch(() => null)
        return NextResponse.json({
          ok: Boolean(data?.ok),
          checked: Boolean(data?.checked),
          exists: typeof data?.exists === 'boolean' ? data.exists : null,
        })
      } catch (err) {
        console.warn('[API /api/client-auth/check-whatsapp] Error consultando worker:', err)
        return NextResponse.json({ ok: false, checked: false, exists: null }, { status: 200 })
      } finally {
        clearTimeout(timer)
      }
    }

    const manager = getWhatsAppBaileysManager()
    const result = await manager.checkPhoneOnWhatsApp(normalized, targetBusinessId)
    return NextResponse.json({
      ok: Boolean(result?.ok),
      checked: Boolean(result?.checked),
      exists: typeof result?.exists === 'boolean' ? result.exists : null,
    })
  } catch (error) {
    console.warn('[API /api/client-auth/check-whatsapp] Error inesperado:', error)
    return NextResponse.json({ ok: false, checked: false, exists: null }, { status: 200 })
  }
}

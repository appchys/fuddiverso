import { NextRequest, NextResponse } from 'next/server'
import { ADMIN_WHATSAPP_SESSION_ID } from '@/lib/whatsapp-baileys-manager'
import {
  previewOpeningMenuCheckForBusiness,
  runOpeningMenuCheckTick,
  sendOpeningMenuCheckToBusiness,
} from '@/lib/store-auto-messages'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const WORKER_URL = (process.env.WHATSAPP_WORKER_URL || '').trim().replace(/\/+$/, '')
const WORKER_SECRET = (process.env.WHATSAPP_WORKER_SECRET || '').trim()

function isAdminAuthorized(req: NextRequest): boolean {
  const adminHeader = (req.headers.get('x-fuddi-admin') || '').trim()
  return adminHeader === 'authenticated'
}

async function callWorkerBridge(body: Record<string, unknown>) {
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
      businessId: ADMIN_WHATSAPP_SESSION_ID,
      ...body,
    }),
    cache: 'no-store',
  })
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, data }
}

export async function POST(req: NextRequest) {
  try {
    if (!isAdminAuthorized(req)) {
      return NextResponse.json(
        { error: 'Se requiere sesión de Administrador (/admin)' },
        { status: 401 }
      )
    }

    const body = await req.json()
    const mode = String(body?.mode || 'single').trim()

    if (mode === 'preview') {
      const businessId = String(body?.businessId || '').trim()
      if (!businessId) {
        return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
      }
      const preview = await previewOpeningMenuCheckForBusiness(businessId, {
        template: typeof body?.template === 'string' ? body.template : undefined,
        includeVariants:
          typeof body?.includeVariants === 'boolean' ? body.includeVariants : undefined,
        maxItemsPerSection:
          typeof body?.maxItemsPerSection === 'number' ? body.maxItemsPerSection : undefined,
      })
      return NextResponse.json(preview, { status: preview.ok ? 200 : 400 })
    }

    if (mode === 'single') {
      const businessId = String(body?.businessId || '').trim()
      if (!businessId) {
        return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
      }
      const testPhone = String(body?.testPhone || '').trim() || undefined
      const trigger = testPhone ? 'test' : 'manual'

      if (WORKER_URL) {
        try {
          const workerRes = await callWorkerBridge({
            action: 'send-opening-menu-check',
            targetBusinessId: businessId,
            trigger,
            testPhone,
            force: true,
          })
          return NextResponse.json(workerRes.data, { status: workerRes.status })
        } catch (err: any) {
          console.warn('[API store-auto-messages/send] Falló worker, intentando local:', err)
        }
      }

      const result = await sendOpeningMenuCheckToBusiness({
        businessId,
        trigger,
        testPhone,
        force: true,
      })
      return NextResponse.json(result, { status: result.ok ? 200 : 400 })
    }

    if (mode === 'run_tick') {
      const forceAllToday = Boolean(body?.forceAllToday)

      if (WORKER_URL) {
        try {
          const workerRes = await callWorkerBridge({
            action: 'run-opening-menu-tick',
            forceAllToday,
          })
          return NextResponse.json(workerRes.data, { status: workerRes.status })
        } catch (err: any) {
          console.warn('[API store-auto-messages/send] Falló worker en tick, intentando local:', err)
        }
      }

      const result = await runOpeningMenuCheckTick({ forceAllToday })
      return NextResponse.json({ ok: true, ...result })
    }

    return NextResponse.json({ error: 'Modo no soportado' }, { status: 400 })
  } catch (err: any) {
    console.error('[API POST /api/admin/store-auto-messages/send] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error ejecutando envío automático' },
      { status: 500 }
    )
  }
}

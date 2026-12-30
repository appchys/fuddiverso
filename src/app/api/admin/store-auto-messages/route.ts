import { NextRequest, NextResponse } from 'next/server'
import {
  DEFAULT_OPENING_MENU_TEMPLATE,
  DEFAULT_ORDER_FOLLOWUP_TEMPLATE,
  getStoreAutoMessagesDashboardData,
  saveStoreAutoMessagesConfig,
} from '@/lib/store-auto-messages'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function isAdminAuthorized(req: NextRequest): boolean {
  const adminHeader = (req.headers.get('x-fuddi-admin') || '').trim()
  return adminHeader === 'authenticated'
}

export async function GET(req: NextRequest) {
  try {
    if (!isAdminAuthorized(req)) {
      return NextResponse.json(
        { error: 'Se requiere sesión de Administrador (/admin)' },
        { status: 401 }
      )
    }

    const data = await getStoreAutoMessagesDashboardData()
    return NextResponse.json({
      ok: true,
      ...data,
      defaults: {
        orderFollowUpTemplate: DEFAULT_ORDER_FOLLOWUP_TEMPLATE,
        openingMenuTemplate: DEFAULT_OPENING_MENU_TEMPLATE,
      },
    })
  } catch (err: any) {
    console.error('[API GET /api/admin/store-auto-messages] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error cargando mensajes automáticos para tiendas' },
      { status: 500 }
    )
  }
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
    const payload = body?.config && typeof body.config === 'object' ? body.config : body
    const saved = await saveStoreAutoMessagesConfig({
      newOrder: payload?.newOrder,
      openingMenuCheck: payload?.openingMenuCheck,
    })

    const dashboard = await getStoreAutoMessagesDashboardData()
    return NextResponse.json({
      ok: true,
      config: saved,
      todayDateKey: dashboard.todayDateKey,
      featuredStores: dashboard.featuredStores,
      recentLogs: dashboard.recentLogs,
      defaults: {
        orderFollowUpTemplate: DEFAULT_ORDER_FOLLOWUP_TEMPLATE,
        openingMenuTemplate: DEFAULT_OPENING_MENU_TEMPLATE,
      },
    })
  } catch (err: any) {
    console.error('[API POST /api/admin/store-auto-messages] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error guardando configuración de mensajes automáticos' },
      { status: 500 }
    )
  }
}

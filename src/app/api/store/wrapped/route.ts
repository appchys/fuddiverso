import { NextRequest, NextResponse } from 'next/server'
import { getWrappedYear } from '@/lib/store-wrapped'
import {
  getClientStoreWrappedPersonalServer,
  getStoreWrappedSnapshotServer,
} from '@/lib/store-wrapped-server'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const businessId = String(searchParams.get('businessId') || '').trim()
    if (!businessId) {
      return NextResponse.json(
        { ok: false, error: 'businessId requerido' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const year = getWrappedYear()
    const snapshot = await getStoreWrappedSnapshotServer(businessId, year)
    if (!snapshot) {
      return NextResponse.json(
        { ok: true, year, available: false, store: null },
        {
          headers: {
            'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
          },
        }
      )
    }

    return NextResponse.json(
      {
        ok: true,
        year,
        available: snapshot.general.available,
        store: snapshot.general,
      },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        },
      }
    )
  } catch (error) {
    console.error('[API /api/store/wrapped] GET Error:', error)
    return NextResponse.json(
      { ok: false, error: 'No se pudo cargar el Wrapped de la tienda' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    const businessId = String(body?.businessId || '').trim()
    if (!businessId) {
      return NextResponse.json(
        { ok: false, error: 'businessId requerido' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const year = getWrappedYear()
    const snapshot = await getStoreWrappedSnapshotServer(businessId, year)
    if (!snapshot) {
      return NextResponse.json(
        { ok: true, year, available: false, store: null, personal: null },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const personal = await getClientStoreWrappedPersonalServer({
      businessId,
      year,
      clientId: typeof body?.clientId === 'string' ? body.clientId.trim() : undefined,
      phone: typeof body?.phone === 'string' ? body.phone.trim() : undefined,
      additionalPhones: Array.isArray(body?.additionalPhones) ? body.additionalPhones : undefined,
      internalSnapshot: snapshot,
    })

    return NextResponse.json(
      {
        ok: true,
        year,
        available: snapshot.general.available,
        store: snapshot.general,
        personal,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    console.error('[API /api/store/wrapped] POST Error:', error)
    return NextResponse.json(
      { ok: false, error: 'No se pudo calcular tu Wrapped personal' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }
}

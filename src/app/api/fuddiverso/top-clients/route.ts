import { NextResponse, after } from 'next/server'
import {
  getTopClientsSnapshotServer,
  isTopClientsSnapshotStale,
  syncTopClientsIncrementalServer,
} from '@/lib/top-clients-server'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const snapshot = await getTopClientsSnapshotServer()
    if (!snapshot) {
      return NextResponse.json(
        { error: 'No se pudo cargar el top de clientes' },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    if (isTopClientsSnapshotStale(snapshot)) {
      try {
        after(async () => {
          await syncTopClientsIncrementalServer()
        })
      } catch {
        void syncTopClientsIncrementalServer()
      }
    }

    return NextResponse.json(snapshot, {
      headers: {
        'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=600',
      },
    })
  } catch (error) {
    console.error('[API /api/fuddiverso/top-clients] Error:', error)
    return NextResponse.json(
      { error: 'No se pudo cargar el top de clientes' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }
}

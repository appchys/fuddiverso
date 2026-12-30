import { NextRequest, NextResponse } from 'next/server'
import { getFuddiversoFeedPageServer } from '@/lib/fuddiverso-server'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const rawOffset = Number(searchParams.get('offset') ?? '0')
    const rawLimit = Number(searchParams.get('limit') ?? '10')

    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0
    const limit = Number.isFinite(rawLimit)
      ? Math.min(30, Math.max(1, Math.floor(rawLimit)))
      : 10

    const page = await getFuddiversoFeedPageServer(offset, limit)

    return NextResponse.json(page, {
      headers: {
        'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=120',
      },
    })
  } catch (error) {
    console.error('[API /api/fuddiverso/feed] Error:', error)
    return NextResponse.json(
      { error: 'No se pudo cargar el feed de Fuddiverso' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }
}

import { NextRequest, NextResponse } from 'next/server'

const GMP_SOLUTION_ID = 'gmp_git_agentskills_v1'
const PHOTO_NAME_REGEX = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/

export async function GET(req: NextRequest) {
  const photoName = req.nextUrl.searchParams.get('name')?.trim() || ''
  if (!PHOTO_NAME_REGEX.test(photoName)) {
    return NextResponse.json({ error: 'Referencia de foto inválida' }, { status: 400 })
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'API key no configurada' }, { status: 500 })
  }

  try {
    const mediaUrl = `https://places.googleapis.com/v1/${photoName}/media?maxWidthPx=400&maxHeightPx=400&skipHttpRedirect=true`
    const response = await fetch(mediaUrl, {
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
      },
      cache: 'no-store',
    })

    if (!response.ok) {
      return new NextResponse(null, { status: response.status })
    }

    const data = await response.json().catch(() => null)
    const photoUri = typeof data?.photoUri === 'string' ? data.photoUri : ''
    if (!photoUri) {
      return new NextResponse(null, { status: 404 })
    }

    return NextResponse.redirect(photoUri, { status: 302 })
  } catch {
    return new NextResponse(null, { status: 502 })
  }
}

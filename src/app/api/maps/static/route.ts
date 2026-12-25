import { NextRequest, NextResponse } from 'next/server'

export async function GET(req: NextRequest) {
  const lat = Number(req.nextUrl.searchParams.get('lat'))
  const lng = Number(req.nextUrl.searchParams.get('lng'))
  const zoomRaw = Number(req.nextUrl.searchParams.get('zoom') || 16)
  const zoom = Number.isFinite(zoomRaw) ? Math.min(Math.max(Math.round(zoomRaw), 10), 20) : 16

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return NextResponse.json({ error: 'Coordenadas inválidas' }, { status: 400 })
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'Google Maps API key no configurada' }, { status: 500 })
  }

  const params = new URLSearchParams({
    center: `${lat},${lng}`,
    zoom: String(zoom),
    size: '640x320',
    scale: '2',
    maptype: 'roadmap',
    language: 'es',
    region: 'EC',
    markers: `color:0xC11640|${lat},${lng}`,
    key: apiKey,
  })

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)

  try {
    const res = await fetch(`https://maps.googleapis.com/maps/api/staticmap?${params.toString()}`, {
      signal: controller.signal,
      cache: 'force-cache',
    })

    if (!res.ok) {
      return NextResponse.json(
        { error: `No se pudo generar el mapa estático (HTTP ${res.status})` },
        { status: res.status }
      )
    }

    const contentType = res.headers.get('content-type') || 'image/png'
    const buffer = await res.arrayBuffer()

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400',
      },
    })
  } catch (error) {
    console.error('[API /api/maps/static] Error:', error)
    return NextResponse.json({ error: 'Error al cargar el mapa estático' }, { status: 502 })
  } finally {
    clearTimeout(timeout)
  }
}

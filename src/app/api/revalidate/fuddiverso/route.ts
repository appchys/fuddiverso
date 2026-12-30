import { NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'

export async function POST() {
  try {
    revalidateTag('fuddiverso-feed')
    revalidatePath('/fuddiverso')
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('[revalidate/fuddiverso] Error revalidando feed:', error)
    return NextResponse.json({ ok: false }, { status: 200 })
  }
}

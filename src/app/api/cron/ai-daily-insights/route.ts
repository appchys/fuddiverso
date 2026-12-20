import { NextRequest, NextResponse } from 'next/server'
import { generateDailyAiReport } from '@/lib/ai-agent-insights'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  return handleDailyInsightsCron(req)
}

export async function POST(req: NextRequest) {
  return handleDailyInsightsCron(req)
}

async function handleDailyInsightsCron(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const dateKey = searchParams.get('date') || undefined
  const sendWhatsApp = searchParams.get('send') !== 'false'

  try {
    const res = await generateDailyAiReport({
      dateKey,
      runPendingEvaluations: true,
      sendWhatsApp,
    })

    if (!res.ok) {
      return NextResponse.json(
        { success: false, error: res.error || 'No se pudo generar el resumen diario de Iris' },
        { status: 500 }
      )
    }

    return NextResponse.json({
      success: true,
      dateKey: res.report?.dateKey,
      whatsappSent: res.whatsappSent,
      metrics: res.report?.metrics,
      proposalsCount: res.report?.proposals?.length || 0,
    })
  } catch (err: any) {
    console.error('[Cron /api/cron/ai-daily-insights] Error:', err)
    return NextResponse.json(
      { success: false, error: err?.message || 'Error desconocido' },
      { status: 500 }
    )
  }
}

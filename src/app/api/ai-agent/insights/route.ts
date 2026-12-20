import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminDb } from '@/lib/firebase-admin'
import { getEcuadorDateKey } from '@/lib/ai-agent-logs'
import {
  applyAiReportProposals,
  applyInsightCardImprovement,
  ensureDayEvaluationsComplete,
  evaluateCompletedOrderInsight,
  generateDailyAiReport,
  getAiInsightsConfig,
  getDailyAiReport,
  listConversationInsights,
  resolveInsightRecipientPhones,
  revertInsightCardImprovement,
  saveAiInsightsConfig,
  sendDailyAiReportViaWhatsApp,
} from '@/lib/ai-agent-insights'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function isAdminAuthorized(req: NextRequest): boolean {
  return (req.headers.get('x-fuddi-admin') || '').trim() === 'authenticated'
}

export async function GET(req: NextRequest) {
  try {
    if (!isAdminAuthorized(req)) {
      return NextResponse.json(
        { error: 'Se requiere sesión de Administrador (/admin)' },
        { status: 401 }
      )
    }

    const dateParam = req.nextUrl.searchParams.get('date')?.trim() || ''
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : getEcuadorDateKey(new Date())
    const businessId = req.nextUrl.searchParams.get('businessId')?.trim() || undefined
    const includeStores = req.nextUrl.searchParams.get('includeStores') === 'true'

    const [config, report, insights] = await Promise.all([
      getAiInsightsConfig(),
      getDailyAiReport(dateKey),
      listConversationInsights({ dateKey, businessId, limit: 160 }),
    ])
    const effectiveRecipients = await resolveInsightRecipientPhones(config)

    let stores: Array<{ id: string; name: string; username: string }> | undefined
    if (includeStores) {
      const db = ensureAdminDb()
      if (db) {
        const snap = await db.collection('businesses').get()
        stores = snap.docs
          .map((d) => {
            const data = d.data() || {}
            return {
              id: d.id,
              name: String(data.name || data.businessName || d.id).trim(),
              username: String(data.username || '').trim(),
            }
          })
          .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      }
    }

    return NextResponse.json({
      ok: true,
      dateKey,
      todayKey: getEcuadorDateKey(new Date()),
      config,
      effectiveRecipients,
      report,
      insights,
      ...(stores ? { stores } : {}),
    })
  } catch (err: any) {
    console.error('[API GET /api/ai-agent/insights] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error cargando evaluaciones y resumen diario de Iris' },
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

    const body = await req.json().catch(() => ({}))
    const action = String(body?.action || '').trim()
    const dateParam = String(body?.dateKey || '').trim()
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : getEcuadorDateKey(new Date())

    if (action === 'save_config') {
      const rawCfg = body?.config && typeof body.config === 'object' ? body.config : {}
      const saved = await saveAiInsightsConfig(rawCfg)
      const effectiveRecipients = await resolveInsightRecipientPhones(saved)
      return NextResponse.json({
        ok: true,
        config: saved,
        effectiveRecipients,
      })
    }

    if (action === 'evaluate_order') {
      const orderId = String(body?.orderId || '').trim()
      if (!orderId) {
        return NextResponse.json({ error: 'orderId es requerido' }, { status: 400 })
      }
      const res = await evaluateCompletedOrderInsight({
        orderId,
        force: body?.force === true,
      })
      return NextResponse.json({ ...res })
    }

    if (action === 'evaluate_day') {
      const businessId = String(body?.businessId || '').trim() || undefined
      const evalRes = await ensureDayEvaluationsComplete({
        dateKey,
        businessId,
        force: body?.force === true,
      })
      const insights = await listConversationInsights({ dateKey, businessId, limit: 160 })
      return NextResponse.json({
        ok: true,
        ...evalRes,
        insights,
      })
    }

    if (action === 'generate_report') {
      const gen = await generateDailyAiReport({
        dateKey,
        runPendingEvaluations: body?.runPendingEvaluations !== false,
        forceReevaluateAll: body?.forceReevaluateAll === true,
        sendWhatsApp: body?.sendWhatsApp === true,
      })
      if (!gen.ok) {
        return NextResponse.json(
          { error: gen.error || 'No se pudo generar el resumen diario' },
          { status: 400 }
        )
      }
      const insights = await listConversationInsights({ dateKey, limit: 160 })
      return NextResponse.json({
        ok: true,
        report: gen.report,
        whatsappSent: gen.whatsappSent,
        insights,
      })
    }

    if (action === 'send_whatsapp_report') {
      const res = await sendDailyAiReportViaWhatsApp(dateKey)
      if (!res.ok) {
        return NextResponse.json(
          { error: res.error || 'No se pudo enviar el resumen a WhatsApp' },
          { status: 400 }
        )
      }
      return NextResponse.json({
        ok: true,
        sentCount: res.sentCount,
        queuedCount: res.queuedCount,
        report: res.report,
      })
    }

    if (action === 'apply_proposal' || action === 'reject_proposal') {
      const proposalIds: string[] | 'all' =
        body?.proposalIds === 'all'
          ? 'all'
          : Array.isArray(body?.proposalIds)
            ? body.proposalIds.map((x: any) => String(x || ''))
            : body?.proposalId
              ? [String(body.proposalId)]
              : []

      const res = await applyAiReportProposals({
        dateKey,
        proposalIds,
        action: action === 'apply_proposal' ? 'approve' : 'reject',
        actorLabel: 'Super-Admin Web',
        overrideText: typeof body?.overrideText === 'string' ? body.overrideText : undefined,
        sendStoreMessagesNow: body?.sendStoreMessagesNow === true,
      })

      if (!res.ok && res.applied.length === 0) {
        return NextResponse.json(
          { error: res.error || 'No se pudo aplicar la propuesta' },
          { status: 400 }
        )
      }

      return NextResponse.json({
        ok: true,
        applied: res.applied,
        report: res.report,
      })
    }

    if (action === 'apply_card_improvement') {
      const insightId = String(body?.insightId || '').trim()
      const improvementText = String(body?.improvementText || '').trim()
      const scope = body?.scope === 'global' ? 'global' : 'store'
      const isCustom = body?.isCustom === true

      const res = await applyInsightCardImprovement({
        insightId,
        improvementText,
        scope,
        isCustom,
        actorLabel: 'Super-Admin Web',
      })
      if (!res.ok) {
        return NextResponse.json(
          { error: res.error || 'No se pudo aprobar la mejora' },
          { status: 400 }
        )
      }
      return NextResponse.json({
        ok: true,
        insight: res.insight,
        applied: res.applied,
      })
    }

    if (action === 'revert_card_improvement') {
      const insightId = String(body?.insightId || '').trim()
      const appliedId = String(body?.appliedId || '').trim()

      const res = await revertInsightCardImprovement({
        insightId,
        appliedId,
      })
      if (!res.ok) {
        return NextResponse.json(
          { error: res.error || 'No se pudo revertir la mejora' },
          { status: 400 }
        )
      }
      return NextResponse.json({
        ok: true,
        insight: res.insight,
      })
    }

    return NextResponse.json({ error: 'Acción no soportada' }, { status: 400 })
  } catch (err: any) {
    console.error('[API POST /api/ai-agent/insights] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error procesando solicitud de insights' },
      { status: 500 }
    )
  }
}

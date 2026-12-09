import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'
import {
  getEcuadorDateKey,
  listAiAgentLogs,
  updateAiAgentLogReview,
} from '@/lib/ai-agent-logs'
import {
  addGlobalLearnedRule,
  addStoreLearnedRule,
} from '@/lib/ai-agent-trainer'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function isAdminHeaderAuthorized(req: NextRequest): boolean {
  return (req.headers.get('x-fuddi-admin') || '').trim() === 'authenticated'
}

async function verifyLogsAccess(
  req: NextRequest,
  businessId: string
): Promise<
  | { ok: true; isAdmin: boolean; actorLabel: string }
  | { ok: false; response: NextResponse }
> {
  if (isAdminHeaderAuthorized(req)) {
    return { ok: true, isAdmin: true, actorLabel: 'Super-Admin Web' }
  }

  const adminAuth = ensureAdminAuth()
  const adminDb = ensureAdminDb()

  if (!adminAuth || !adminDb) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Servicio de autenticación no disponible' },
        { status: 500 }
      ),
    }
  }

  const authHeader = req.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }),
    }
  }

  let decoded: any
  try {
    decoded = await adminAuth.verifyIdToken(token)
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Sesión inválida o expirada' }, { status: 401 }),
    }
  }

  const uid = String(decoded?.uid || '')
  const email = String(decoded?.email || '').trim().toLowerCase()
  const tokenBusinessId = String(decoded?.businessId || '').trim()

  const bizSnap = await adminDb.collection('businesses').doc(businessId).get()
  if (!bizSnap.exists) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Negocio no encontrado' }, { status: 404 }),
    }
  }

  const biz = bizSnap.data() || {}
  const ownerId = String(biz.ownerId || '')
  const bizEmail = String(biz.email || '').trim().toLowerCase()
  const adminEmails: string[] = Array.isArray(biz.adminEmails)
    ? biz.adminEmails.map((e: any) => String(e || '').trim().toLowerCase())
    : []
  const administrators: any[] = Array.isArray(biz.administrators) ? biz.administrators : []

  const isAuthorized =
    (uid && ownerId && uid === ownerId) ||
    (tokenBusinessId && tokenBusinessId === businessId) ||
    (email && bizEmail && email === bizEmail) ||
    (email && adminEmails.includes(email)) ||
    administrators.some(
      (a) =>
        (uid && a?.uid && String(a.uid) === uid) ||
        (email && a?.email && String(a.email).trim().toLowerCase() === email)
    )

  if (!isAuthorized) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'No tienes permiso para ver el diario del agente IA de esta tienda' },
        { status: 403 }
      ),
    }
  }

  return { ok: true, isAdmin: false, actorLabel: email || uid || 'Tienda' }
}

export async function GET(req: NextRequest) {
  try {
    const listStores = req.nextUrl.searchParams.get('listStores') === 'true'
    if (listStores) {
      if (!isAdminHeaderAuthorized(req)) {
        return NextResponse.json(
          { error: 'Se requiere sesión de Administrador (/admin)' },
          { status: 401 }
        )
      }
      const adminDb = ensureAdminDb()
      if (!adminDb) {
        return NextResponse.json({ error: 'Base de datos no disponible' }, { status: 500 })
      }
      const snap = await adminDb.collection('businesses').get()
      const stores = snap.docs
        .map((d) => {
          const data = d.data() || {}
          return {
            id: d.id,
            name: String(data.name || data.businessName || d.id).trim(),
            username: String(data.username || '').trim(),
          }
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'es'))

      return NextResponse.json({ ok: true, stores })
    }

    const businessId = req.nextUrl.searchParams.get('businessId')?.trim() || ''
    if (!businessId) {
      return NextResponse.json({ error: 'businessId es requerido' }, { status: 400 })
    }

    const authCheck = await verifyLogsAccess(req, businessId)
    if (!authCheck.ok) return authCheck.response

    const dateParam = req.nextUrl.searchParams.get('date')?.trim() || ''
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(dateParam)
      ? dateParam
      : getEcuadorDateKey(new Date())
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 120)
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 120

    const { logs, summary } = await listAiAgentLogs({ businessId, dateKey, limit })

    return NextResponse.json({
      ok: true,
      dateKey,
      todayKey: getEcuadorDateKey(new Date()),
      summary,
      logs,
    })
  } catch (err: any) {
    console.error('[API GET /api/ai-agent/logs] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error cargando el diario del agente IA' },
      { status: 500 }
    )
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const businessId = String(body?.businessId || '').trim()
    const logId = String(body?.logId || '').trim()
    const action = String(body?.action || '').trim()

    if (!businessId || !logId) {
      return NextResponse.json({ error: 'businessId y logId son requeridos' }, { status: 400 })
    }

    const authCheck = await verifyLogsAccess(req, businessId)
    if (!authCheck.ok) return authCheck.response

    const feedback = typeof body?.feedback === 'string' ? body.feedback.trim() : ''

    if (action === 'mark_ok') {
      const res = await updateAiAgentLogReview({
        businessId,
        logId,
        status: 'ok',
        feedback: feedback || undefined,
        reviewedBy: authCheck.actorLabel,
      })
      if (!res.ok) {
        return NextResponse.json({ error: res.error || 'Error actualizando log' }, { status: 400 })
      }
      return NextResponse.json({ ok: true, status: 'ok' })
    }

    if (action === 'mark_error') {
      const res = await updateAiAgentLogReview({
        businessId,
        logId,
        status: 'error',
        feedback: feedback || 'Error reportado desde el diario',
        reviewedBy: authCheck.actorLabel,
      })
      if (!res.ok) {
        return NextResponse.json({ error: res.error || 'Error actualizando log' }, { status: 400 })
      }
      return NextResponse.json({ ok: true, status: 'error' })
    }

    if (action === 'correct') {
      const correctionInstruction = String(body?.correctionInstruction || '').trim()
      if (!correctionInstruction) {
        return NextResponse.json(
          { error: 'Escribe la corrección o instrucción que debe aprender Iris' },
          { status: 400 }
        )
      }

      const requestedScope = body?.scope === 'global' ? 'global' : 'store'
      if (requestedScope === 'global' && !authCheck.isAdmin) {
        return NextResponse.json(
          { error: 'Solo el administrador global puede guardar reglas globales' },
          { status: 403 }
        )
      }

      const ruleRes =
        requestedScope === 'global'
          ? await addGlobalLearnedRule({
              rawInstruction: correctionInstruction,
              source: 'web',
              addedByName: authCheck.actorLabel,
            })
          : await addStoreLearnedRule({
              businessId,
              rawInstruction: correctionInstruction,
              source: 'web',
              addedByName: authCheck.actorLabel,
            })

      if (!ruleRes.ok || !ruleRes.rule) {
        return NextResponse.json(
          { error: ruleRes.error || 'No se pudo guardar la regla de corrección' },
          { status: 400 }
        )
      }

      await updateAiAgentLogReview({
        businessId,
        logId,
        status: 'corrected',
        feedback: feedback || correctionInstruction,
        correctionRuleId: ruleRes.rule.id,
        correctionRuleText: ruleRes.rule.rule,
        correctionScope: requestedScope,
        reviewedBy: authCheck.actorLabel,
      })

      return NextResponse.json({
        ok: true,
        status: 'corrected',
        rule: ruleRes.rule,
        replacedRule: ruleRes.replacedRule || null,
        scope: requestedScope,
      })
    }

    return NextResponse.json({ error: 'Acción no soportada' }, { status: 400 })
  } catch (err: any) {
    console.error('[API POST /api/ai-agent/logs] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error guardando revisión del diario' },
      { status: 500 }
    )
  }
}

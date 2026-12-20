import { NextRequest, NextResponse } from 'next/server'
import {
  DEFAULT_GLOBAL_AI_RULES,
  getAiDailyUsageSummary,
  getAvailableAiProviders,
  getGlobalAiAgentConfig,
  saveGlobalAiAgentConfig,
} from '@/lib/ai-chat-agent'
import {
  getStoreAssistantConfig,
  saveStoreAssistantConfig,
} from '@/lib/store-assistant-agent'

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

    const [config, storeAssistantConfig, usageSummary] = await Promise.all([
      getGlobalAiAgentConfig(true),
      getStoreAssistantConfig(true),
      getAiDailyUsageSummary(),
    ])
    const availableProviders = getAvailableAiProviders()

    return NextResponse.json({
      ok: true,
      config,
      storeAssistantConfig,
      defaultBaseRules: DEFAULT_GLOBAL_AI_RULES,
      availableProviders,
      usageSummary,
    })
  } catch (err: any) {
    console.error('[API GET /api/ai-agent/global-config] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error cargando configuración global del agente de IA' },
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
    const hasStoreAssistantPayload =
      body?.storeAssistantConfig && typeof body.storeAssistantConfig === 'object'
    const hasGlobalPayload =
      (body?.config && typeof body.config === 'object') ||
      typeof body?.baseRules === 'string' ||
      typeof body?.extraGlobalInstructions === 'string' ||
      Array.isArray(body?.globalLearnedRules) ||
      Array.isArray(body?.globalTrainerPhones) ||
      Array.isArray(body?.readPermissions)

    let savedGlobal = undefined
    if (hasGlobalPayload) {
      const payload = body?.config && typeof body.config === 'object' ? body.config : body
      savedGlobal = await saveGlobalAiAgentConfig({
        baseRules: typeof payload?.baseRules === 'string' ? payload.baseRules : undefined,
        extraGlobalInstructions:
          typeof payload?.extraGlobalInstructions === 'string'
            ? payload.extraGlobalInstructions
            : undefined,
        globalLearnedRules: Array.isArray(payload?.globalLearnedRules)
          ? payload.globalLearnedRules
          : undefined,
        globalTrainerPhones: Array.isArray(payload?.globalTrainerPhones)
          ? payload.globalTrainerPhones
          : undefined,
        readPermissions: Array.isArray(payload?.readPermissions)
          ? payload.readPermissions
          : undefined,
      })
    } else {
      savedGlobal = await getGlobalAiAgentConfig(true)
    }

    let savedStoreAssistant = undefined
    if (hasStoreAssistantPayload) {
      const sa = body.storeAssistantConfig
      savedStoreAssistant = await saveStoreAssistantConfig({
        enabled: typeof sa.enabled === 'boolean' ? sa.enabled : undefined,
        provider: typeof sa.provider === 'string' ? sa.provider : undefined,
        tone: typeof sa.tone === 'string' ? sa.tone : undefined,
        customInstructions:
          typeof sa.customInstructions === 'string' ? sa.customInstructions : undefined,
        cooldownSeconds:
          typeof sa.cooldownSeconds === 'number' ? sa.cooldownSeconds : undefined,
      })
    } else {
      savedStoreAssistant = await getStoreAssistantConfig(true)
    }

    const availableProviders = getAvailableAiProviders()

    return NextResponse.json({
      ok: true,
      config: savedGlobal,
      storeAssistantConfig: savedStoreAssistant,
      defaultBaseRules: DEFAULT_GLOBAL_AI_RULES,
      availableProviders,
    })
  } catch (err: any) {
    console.error('[API POST /api/ai-agent/global-config] Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Error guardando configuración global del agente de IA' },
      { status: 500 }
    )
  }
}

import { ensureAdminDb } from '@/lib/firebase-admin'
import {
  getAiAgentConfig,
  getGlobalAiAgentConfig,
  runTextCompletionWithProviders,
  saveAiAgentConfig,
  saveGlobalAiAgentConfig,
  type AiLearnedRule,
  type AiLearnedRuleSource,
} from '@/lib/ai-chat-agent'

// ============================================================================
// Normalización y autorización de teléfonos entrenadores
// ============================================================================

export function normalizeTrainerPhoneDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('593') && digits.length >= 11) {
    return '0' + digits.slice(3)
  }
  if (digits.startsWith('9') && digits.length === 9) {
    return '0' + digits
  }
  return digits
}

export function trainerPhoneMatchKey(raw: string): string {
  const norm = normalizeTrainerPhoneDigits(raw)
  return norm.length >= 9 ? norm.slice(-9) : norm
}

function getEnvAdminPhoneKeys(): Set<string> {
  const raw = String(process.env.FUDDI_ADMIN_PHONES || '').trim()
  const keys = new Set<string>()
  if (!raw) return keys
  for (const part of raw.split(/[,;\n]+/)) {
    const k = trainerPhoneMatchKey(part)
    if (k.length >= 9) keys.add(k)
  }
  return keys
}

export async function isGlobalTrainerAuthorized(senderPhone: string): Promise<boolean> {
  const targetKey = trainerPhoneMatchKey(senderPhone)
  if (!targetKey || targetKey.length < 9) return false

  if (getEnvAdminPhoneKeys().has(targetKey)) return true

  const globalConfig = await getGlobalAiAgentConfig()
  const phones = Array.isArray(globalConfig.globalTrainerPhones)
    ? globalConfig.globalTrainerPhones
    : []
  return phones.some((p) => trainerPhoneMatchKey(p) === targetKey)
}

export async function isStoreTrainerAuthorized(
  businessId: string,
  senderPhone: string,
  options?: { isSelfChat?: boolean }
): Promise<boolean> {
  if (options?.isSelfChat) return true
  if (!businessId) return false

  const targetKey = trainerPhoneMatchKey(senderPhone)
  if (!targetKey || targetKey.length < 9) return false

  // Super-admins globales también pueden entrenar cualquier tienda
  if (await isGlobalTrainerAuthorized(senderPhone)) return true

  // Revisar teléfonos adicionales configurados en el Agente IA de la tienda
  const aiConfig = await getAiAgentConfig(businessId).catch(() => null)
  if (
    aiConfig &&
    Array.isArray(aiConfig.trainerPhones) &&
    aiConfig.trainerPhones.some((p) => trainerPhoneMatchKey(p) === targetKey)
  ) {
    return true
  }

  // Revisar teléfonos oficiales de la tienda en Firestore
  const db = ensureAdminDb()
  if (!db) return false

  try {
    const bizSnap = await db.collection('businesses').doc(businessId).get()
    if (!bizSnap.exists) return false
    const data = bizSnap.data() || {}
    const rawPhones: string[] = []
    if (Array.isArray(data.whatsappNotificationPhones)) {
      for (const p of data.whatsappNotificationPhones) {
        if (typeof p === 'string' && p.trim()) rawPhones.push(p.trim())
      }
    }
    if (typeof data.whatsapp === 'string' && data.whatsapp.trim()) {
      rawPhones.push(data.whatsapp.trim())
    }
    if (typeof data.phone === 'string' && data.phone.trim()) {
      rawPhones.push(data.phone.trim())
    }
    return rawPhones.some((p) => trainerPhoneMatchKey(p) === targetKey)
  } catch (err) {
    console.warn('[AI Trainer] Error verificando autorización de tienda:', err)
    return false
  }
}

// ============================================================================
// Refinamiento inteligente de reglas con IA (con fallback seguro)
// ============================================================================

async function refineRuleWithAi(
  rawInstruction: string,
  existingRules: AiLearnedRule[]
): Promise<{ rule: string; replaceId: string | null }> {
  const cleaned = String(rawInstruction || '').replace(/\s+/g, ' ').trim().slice(0, 450)
  if (!cleaned) {
    return { rule: '', replaceId: null }
  }

  try {
    const existingList =
      existingRules.length > 0
        ? existingRules.map((r, i) => `${i + 1}. [ID:${r.id}] ${r.rule}`).join('\n')
        : '(Ninguna todavía)'

    const systemPrompt = [
      'Eres un editor experto de instrucciones para un agente de atención al cliente por WhatsApp (llamado Iris).',
      'Tu trabajo es convertir el mensaje informal del dueño en UNA regla clara, directa, accionable y breve en español (máximo 260 caracteres), preservando todos los datos concretos (precios, horarios, productos, condiciones, frases exactas).',
      'Además, revisa si la nueva enseñanza contradice o actualiza directamente alguna de las reglas existentes. Si reemplaza a una existente, devuelve su ID exacto en "replaceId"; si es una regla nueva, devuelve "replaceId": null.',
      'Responde EXCLUSIVAMENTE con un JSON válido sin texto extra ni bloques markdown:',
      '{"rule":"...","replaceId":null}',
    ].join('\n')

    const userPrompt = [
      'Reglas existentes:',
      existingList,
      '',
      `Enseñanza o corrección del dueño: "${cleaned}"`,
    ].join('\n')

    const completion = await runTextCompletionWithProviders({
      provider: 'auto',
      systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    })

    if (completion.ok && completion.text) {
      const jsonMatch = completion.text.match(/\{[\s\S]*\}/)
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0])
        const refinedRule = typeof parsed?.rule === 'string' ? parsed.rule.trim().slice(0, 450) : ''
        const replaceIdRaw = typeof parsed?.replaceId === 'string' ? parsed.replaceId.trim() : ''
        const validReplaceId =
          replaceIdRaw && existingRules.some((r) => r.id === replaceIdRaw) ? replaceIdRaw : null
        if (refinedRule.length >= 4) {
          return { rule: refinedRule, replaceId: validReplaceId }
        }
      }
    }
  } catch (err) {
    console.warn('[AI Trainer] Fallback a texto directo al refinar regla:', err)
  }

  return { rule: cleaned, replaceId: null }
}

// ============================================================================
// CRUD de reglas aprendidas (Por tienda y Global)
// ============================================================================

export interface RuleMutationResult {
  ok: boolean
  rule?: AiLearnedRule
  replacedRule?: AiLearnedRule | null
  totalRules: number
  error?: string
}

export async function addStoreLearnedRule(params: {
  businessId: string
  rawInstruction: string
  source: AiLearnedRuleSource
  addedByPhone?: string
  addedByName?: string
  skipAiRefinement?: boolean
}): Promise<RuleMutationResult> {
  const { businessId, rawInstruction, source, addedByPhone, addedByName, skipAiRefinement } = params
  const cleanRaw = String(rawInstruction || '').trim()
  if (!cleanRaw) {
    return { ok: false, totalRules: 0, error: 'Escribe la instrucción o corrección que quieres guardar.' }
  }

  const config = await getAiAgentConfig(businessId)
  const currentRules = Array.isArray(config.learnedRules) ? [...config.learnedRules] : []

  const refined = skipAiRefinement
    ? { rule: cleanRaw.slice(0, 450), replaceId: null }
    : await refineRuleWithAi(cleanRaw, currentRules)

  if (!refined.rule) {
    return { ok: false, totalRules: currentRules.length, error: 'No se pudo procesar la regla.' }
  }

  const newEntry: AiLearnedRule = {
    id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    rule: refined.rule,
    source,
    addedByPhone: addedByPhone ? normalizeTrainerPhoneDigits(addedByPhone) : undefined,
    addedByName: addedByName?.trim().slice(0, 80) || undefined,
    createdAtMillis: Date.now(),
  }

  let replacedRule: AiLearnedRule | null = null
  let nextRules: AiLearnedRule[]
  if (refined.replaceId) {
    replacedRule = currentRules.find((r) => r.id === refined.replaceId) || null
    nextRules = currentRules.map((r) => (r.id === refined.replaceId ? newEntry : r))
  } else {
    // Evitar duplicado exacto insensible a mayúsculas
    const normNew = refined.rule.toLowerCase()
    const dupIdx = currentRules.findIndex((r) => r.rule.trim().toLowerCase() === normNew)
    if (dupIdx >= 0) {
      replacedRule = currentRules[dupIdx]
      nextRules = [...currentRules]
      nextRules[dupIdx] = newEntry
    } else {
      nextRules = [...currentRules, newEntry].slice(-50)
    }
  }

  const saved = await saveAiAgentConfig(businessId, { learnedRules: nextRules })
  return {
    ok: true,
    rule: newEntry,
    replacedRule,
    totalRules: saved.learnedRules.length,
  }
}

export async function listStoreLearnedRules(businessId: string): Promise<AiLearnedRule[]> {
  const config = await getAiAgentConfig(businessId)
  return Array.isArray(config.learnedRules) ? config.learnedRules : []
}

function findMatchingRuleIndex(rules: AiLearnedRule[], selector: string): number {
  const clean = String(selector || '').trim()
  if (!clean) return -1

  // 1. Por número (1-based)
  if (/^\d+$/.test(clean)) {
    const idx = parseInt(clean, 10) - 1
    if (idx >= 0 && idx < rules.length) return idx
  }

  // 2. Por ID exacto
  const byId = rules.findIndex((r) => r.id === clean)
  if (byId >= 0) return byId

  // 3. Por coincidencia parcial de texto (insensible a mayúsculas y tildes)
  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  const needle = norm(clean)
  if (needle.length >= 3) {
    return rules.findIndex((r) => norm(r.rule).includes(needle))
  }

  return -1
}

export async function removeStoreLearnedRule(
  businessId: string,
  selector: string
): Promise<{ ok: boolean; removed?: AiLearnedRule; totalRules: number; error?: string }> {
  const config = await getAiAgentConfig(businessId)
  const currentRules = Array.isArray(config.learnedRules) ? [...config.learnedRules] : []
  if (currentRules.length === 0) {
    return { ok: false, totalRules: 0, error: 'Tu agente no tiene reglas aprendidas guardadas.' }
  }

  const idx = findMatchingRuleIndex(currentRules, selector)
  if (idx < 0) {
    return {
      ok: false,
      totalRules: currentRules.length,
      error: `No encontré ninguna regla que coincida con "${selector}". Envía #reglas para ver la lista numerada.`,
    }
  }

  const [removed] = currentRules.splice(idx, 1)
  const saved = await saveAiAgentConfig(businessId, { learnedRules: currentRules })
  return { ok: true, removed, totalRules: saved.learnedRules.length }
}

export async function addGlobalLearnedRule(params: {
  rawInstruction: string
  source: AiLearnedRuleSource
  addedByPhone?: string
  addedByName?: string
  skipAiRefinement?: boolean
}): Promise<RuleMutationResult> {
  const { rawInstruction, source, addedByPhone, addedByName, skipAiRefinement } = params
  const cleanRaw = String(rawInstruction || '').trim()
  if (!cleanRaw) {
    return { ok: false, totalRules: 0, error: 'Escribe la regla global que quieres guardar.' }
  }

  const globalConfig = await getGlobalAiAgentConfig(true)
  const currentRules = Array.isArray(globalConfig.globalLearnedRules)
    ? [...globalConfig.globalLearnedRules]
    : []

  const refined = skipAiRefinement
    ? { rule: cleanRaw.slice(0, 450), replaceId: null }
    : await refineRuleWithAi(cleanRaw, currentRules)

  if (!refined.rule) {
    return { ok: false, totalRules: currentRules.length, error: 'No se pudo procesar la regla global.' }
  }

  const newEntry: AiLearnedRule = {
    id: `grule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    rule: refined.rule,
    source,
    addedByPhone: addedByPhone ? normalizeTrainerPhoneDigits(addedByPhone) : undefined,
    addedByName: addedByName?.trim().slice(0, 80) || undefined,
    createdAtMillis: Date.now(),
  }

  let replacedRule: AiLearnedRule | null = null
  let nextRules: AiLearnedRule[]
  if (refined.replaceId) {
    replacedRule = currentRules.find((r) => r.id === refined.replaceId) || null
    nextRules = currentRules.map((r) => (r.id === refined.replaceId ? newEntry : r))
  } else {
    const normNew = refined.rule.toLowerCase()
    const dupIdx = currentRules.findIndex((r) => r.rule.trim().toLowerCase() === normNew)
    if (dupIdx >= 0) {
      replacedRule = currentRules[dupIdx]
      nextRules = [...currentRules]
      nextRules[dupIdx] = newEntry
    } else {
      nextRules = [...currentRules, newEntry].slice(-50)
    }
  }

  const saved = await saveGlobalAiAgentConfig({ globalLearnedRules: nextRules })
  return {
    ok: true,
    rule: newEntry,
    replacedRule,
    totalRules: saved.globalLearnedRules.length,
  }
}

export async function listGlobalLearnedRules(): Promise<AiLearnedRule[]> {
  const globalConfig = await getGlobalAiAgentConfig(true)
  return Array.isArray(globalConfig.globalLearnedRules) ? globalConfig.globalLearnedRules : []
}

export async function removeGlobalLearnedRule(
  selector: string
): Promise<{ ok: boolean; removed?: AiLearnedRule; totalRules: number; error?: string }> {
  const globalConfig = await getGlobalAiAgentConfig(true)
  const currentRules = Array.isArray(globalConfig.globalLearnedRules)
    ? [...globalConfig.globalLearnedRules]
    : []
  if (currentRules.length === 0) {
    return { ok: false, totalRules: 0, error: 'No hay reglas globales aprendidas guardadas.' }
  }

  const idx = findMatchingRuleIndex(currentRules, selector)
  if (idx < 0) {
    return {
      ok: false,
      totalRules: currentRules.length,
      error: `No encontré ninguna regla global que coincida con "${selector}". Envía #reglas-global para ver la lista.`,
    }
  }

  const [removed] = currentRules.splice(idx, 1)
  const saved = await saveGlobalAiAgentConfig({ globalLearnedRules: currentRules })
  return { ok: true, removed, totalRules: saved.globalLearnedRules.length }
}

// ============================================================================
// Comandos directos desde el WhatsApp de la tienda (#aprender, #reglas, etc.)
// ============================================================================

const TRAINING_CMD_REGEX =
  /^[#/]\s*(aprender|enseñar|ensenar|corregir|entrenar|regla|reglas|aprendizajes|borrar|eliminar|global|reglas-global|global-reglas|reglasglobal|borrar-global|eliminar-global|ayuda-ia|ayudaia|entrenar-ayuda)(?:\s+([\s\S]*))?$/i

export function looksLikeTrainingCommand(text: string): boolean {
  const trimmed = String(text || '').trim()
  if (!trimmed || (trimmed[0] !== '#' && trimmed[0] !== '/')) return false
  return TRAINING_CMD_REGEX.test(trimmed)
}

function formatRulesListMessage(title: string, rules: AiLearnedRule[], removeHint: string): string {
  if (rules.length === 0) {
    return `🧠 *${title}*\n\nTodavía no hay reglas guardadas.\nPuedes enseñarme enviando:\n*#aprender* seguido de la corrección o instrucción.`
  }
  const lines = rules.map((r, i) => `${i + 1}. ${r.rule}`)
  return [
    `🧠 *${title}* (${rules.length})`,
    '',
    ...lines,
    '',
    `Para eliminar una, envía: *${removeHint} <número>*`,
  ].join('\n')
}

export async function tryHandleStoreWhatsAppTrainingCommand(params: {
  businessId: string
  senderPhone: string
  senderName?: string
  text: string
  isSelfChat?: boolean
}): Promise<{ handled: boolean; reply?: string }> {
  const trimmed = String(params.text || '').trim()
  const match = trimmed.match(TRAINING_CMD_REGEX)
  if (!match) return { handled: false }

  const rawCmd = match[1]
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
  const arg = String(match[2] || '').trim()

  const isGlobalCmd =
    rawCmd === 'global' ||
    rawCmd === 'reglas-global' ||
    rawCmd === 'global-reglas' ||
    rawCmd === 'reglasglobal' ||
    rawCmd === 'borrar-global' ||
    rawCmd === 'eliminar-global'

  if (isGlobalCmd) {
    const isGlobalAuth = await isGlobalTrainerAuthorized(params.senderPhone)
    if (!isGlobalAuth) {
      // Si no es super-admin, solo avisamos si al menos es dueño autorizado de la tienda;
      // si es un cliente externo, devolvemos handled:false para no revelar el comando.
      const isStoreAuth = await isStoreTrainerAuthorized(params.businessId, params.senderPhone, {
        isSelfChat: params.isSelfChat,
      })
      if (!isStoreAuth) return { handled: false }
      return {
        handled: true,
        reply:
          '⚠️ Solo los teléfonos de administrador global (configurados en /admin/ai-agent) pueden gestionar reglas globales.',
      }
    }

    if (rawCmd === 'reglas-global' || rawCmd === 'global-reglas' || rawCmd === 'reglasglobal') {
      const rules = await listGlobalLearnedRules()
      return {
        handled: true,
        reply: formatRulesListMessage('Reglas Globales de Fuddi', rules, '#borrar-global'),
      }
    }

    if (rawCmd === 'borrar-global' || rawCmd === 'eliminar-global') {
      if (!arg) {
        return {
          handled: true,
          reply: 'Indica el número o texto de la regla global a borrar. Ejemplo: *#borrar-global 1*',
        }
      }
      const res = await removeGlobalLearnedRule(arg)
      if (!res.ok) {
        return { handled: true, reply: `⚠️ ${res.error}` }
      }
      return {
        handled: true,
        reply: `🗑️ *Regla global eliminada:*\n"${res.removed?.rule}"\n\nQuedan ${res.totalRules} regla(s) global(es) activa(s).`,
      }
    }

    // #global <texto>
    if (!arg) {
      return {
        handled: true,
        reply:
          'Escribe la regla global después de *#global*.\nEjemplo: _#global Cuando el cliente pregunte por demoras, responder siempre con amabilidad y sin prometer tiempos exactos._',
      }
    }
    const res = await addGlobalLearnedRule({
      rawInstruction: arg,
      source: 'whatsapp_store',
      addedByPhone: params.senderPhone,
      addedByName: params.senderName,
    })
    if (!res.ok || !res.rule) {
      return { handled: true, reply: `⚠️ ${res.error || 'No se pudo guardar la regla global.'}` }
    }
    const actionLabel = res.replacedRule ? 'Regla global actualizada' : 'Nueva regla global aprendida'
    return {
      handled: true,
      reply: [
        `🌐 *${actionLabel}* (aplica a todas las tiendas):`,
        `• ${res.rule.rule}`,
        res.replacedRule ? `\n_(Reemplazó a: "${res.replacedRule.rule}")_` : '',
        `\nTotal globales activas: ${res.totalRules}`,
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }

  // Comandos por tienda: verificar que el remitente sea dueño/entrenador autorizado
  const isAuthorized = await isStoreTrainerAuthorized(params.businessId, params.senderPhone, {
    isSelfChat: params.isSelfChat,
  })
  if (!isAuthorized) {
    // No revelar comandos internos a clientes no autorizados
    return { handled: false }
  }

  if (rawCmd === 'ayuda-ia' || rawCmd === 'ayudaia' || rawCmd === 'entrenar-ayuda') {
    const isGlobalAuth = await isGlobalTrainerAuthorized(params.senderPhone)
    const lines = [
      '🧠 *Entrenamiento de Iris por WhatsApp*',
      '',
      '• *#aprender <regla>* (o *#corregir*): Guarda una corrección o enseñanza para esta tienda.',
      '• *#reglas*: Muestra todas las reglas aprendidas.',
      '• *#borrar <número>*: Elimina una regla de la lista.',
      '',
      'Ejemplo:',
      '_#aprender Los domingos no hacemos entregas al norte, solo hasta las 6pm._',
    ]
    if (isGlobalAuth) {
      lines.push(
        '',
        '🌐 *Comandos Globales (todas las tiendas):*',
        '• *#global <regla>*',
        '• *#reglas-global*',
        '• *#borrar-global <número>*'
      )
    }
    return { handled: true, reply: lines.join('\n') }
  }

  if (rawCmd === 'reglas' || rawCmd === 'aprendizajes') {
    const rules = await listStoreLearnedRules(params.businessId)
    return {
      handled: true,
      reply: formatRulesListMessage('Reglas aprendidas de esta tienda', rules, '#borrar'),
    }
  }

  if (rawCmd === 'borrar' || rawCmd === 'eliminar') {
    if (!arg) {
      return {
        handled: true,
        reply: 'Indica el número o palabra clave de la regla que quieres borrar. Ejemplo: *#borrar 1*',
      }
    }
    const res = await removeStoreLearnedRule(params.businessId, arg)
    if (!res.ok) {
      return { handled: true, reply: `⚠️ ${res.error}` }
    }
    return {
      handled: true,
      reply: `🗑️ *Regla eliminada:*\n"${res.removed?.rule}"\n\nQuedan ${res.totalRules} regla(s) aprendida(s).`,
    }
  }

  // #aprender / #enseñar / #corregir / #entrenar / #regla
  if (!arg) {
    return {
      handled: true,
      reply:
        'Escribe lo que quieres que aprenda o corrija después del comando.\nEjemplo: _#aprender Cuando pidan combos, aclarar siempre que incluyen bebida._',
    }
  }

  const res = await addStoreLearnedRule({
    businessId: params.businessId,
    rawInstruction: arg,
    source: 'whatsapp_store',
    addedByPhone: params.senderPhone,
    addedByName: params.senderName,
  })
  if (!res.ok || !res.rule) {
    return { handled: true, reply: `⚠️ ${res.error || 'No se pudo guardar la enseñanza.'}` }
  }

  const actionLabel = res.replacedRule ? 'Aprendizaje actualizado' : 'Listo, lo aprendí'
  return {
    handled: true,
    reply: [
      `✅ *${actionLabel}:*`,
      `• ${res.rule.rule}`,
      res.replacedRule ? `\n_(Actualizó la regla anterior: "${res.replacedRule.rule}")_` : '',
      `\nAhora tengo ${res.totalRules} regla(s) aprendida(s). Envía *#reglas* para verlas todas.`,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

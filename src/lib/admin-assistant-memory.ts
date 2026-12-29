import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'

/**
 * Memoria persistente del Asistente de Fuddi por WhatsApp (Super-Admin y Tiendas).
 *
 * Estructura en Firestore:
 *   adminAssistantMemory/{phoneKey}                 → { firstAt, lastAt, totalMessages, role, senderName, businessIds, businessNames }
 *   adminAssistantMemory/{phoneKey}/messages/{id}   → historial completo de conversaciones
 *   adminAssistantMemory/{phoneKey}/memories/{id}   → recuerdos de largo plazo elegidos por el agente
 */

const ROOT = 'adminAssistantMemory'
const MAX_MEMORIES_IN_PROMPT_SUPERADMIN = 80
const MAX_MEMORIES_IN_PROMPT_STORE = 40
const MAX_MEMORY_TEXT = 500

export type MemoryOwnerRole = 'superadmin' | 'store'

export interface MemoryOwnerMeta {
  role?: MemoryOwnerRole
  senderName?: string
  businessIds?: string[]
  businessNames?: string[]
}

export const MEMORY_ACTION_TYPES = new Set(['save_memory', 'forget_memory', 'search_conversations'])

export type MemoryCategory = 'personal' | 'proyecto' | 'preferencia' | 'negocio' | 'pendiente' | 'otro'
const VALID_CATEGORIES: MemoryCategory[] = ['personal', 'proyecto', 'preferencia', 'negocio', 'pendiente', 'otro']

export interface StoredMessage {
  role: 'user' | 'assistant'
  content: string
  at: number
}

export interface LongTermMemory {
  id: string
  text: string
  category: MemoryCategory
  importance: number
  createdAt: number
  updatedAt: number
}

function rootRef(phoneKey: string) {
  const db = ensureAdminDb()
  if (!db) return null
  return db.collection(ROOT).doc(phoneKey)
}

function normalize(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function formatEcDate(ms: number): string {
  return new Date(ms).toLocaleString('es-EC', {
    timeZone: 'America/Guayaquil',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

// ───────────────────────── Historial de conversaciones ─────────────────────────

export async function persistConversationMessages(
  phoneKey: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string; source?: string }>,
  meta?: MemoryOwnerMeta
): Promise<void> {
  try {
    const ref = rootRef(phoneKey)
    if (!ref) return
    const clean = messages
      .map((m) => ({ ...m, content: String(m.content || '').trim().slice(0, 4000) }))
      .filter((m) => m.content)
    if (clean.length === 0) return
    const db = ensureAdminDb()!
    const batch = db.batch()
    const base = Date.now()
    clean.forEach((m, idx) => {
      batch.set(ref.collection('messages').doc(), {
        role: m.role,
        content: m.content,
        source: m.source || 'chat',
        at: base + idx, // conserva el orden dentro del mismo turno
      })
    })
    const rootUpdate: Record<string, unknown> = {
      lastAt: base,
      totalMessages: FieldValue.increment(clean.length),
    }
    if (meta?.role) rootUpdate.role = meta.role
    if (meta?.senderName) rootUpdate.senderName = String(meta.senderName).trim().slice(0, 120)
    if (Array.isArray(meta?.businessIds) && meta.businessIds.length > 0) {
      rootUpdate.businessIds = meta.businessIds.slice(0, 10)
    }
    if (Array.isArray(meta?.businessNames) && meta.businessNames.length > 0) {
      rootUpdate.businessNames = meta.businessNames.slice(0, 10)
    }
    batch.set(ref, rootUpdate, { merge: true })
    await batch.commit()
    const snap = await ref.get()
    if (!snap.get('firstAt')) await ref.set({ firstAt: base }, { merge: true })
  } catch (err) {
    console.warn('[Admin Memory] No se pudo guardar el historial:', err)
  }
}

export async function loadRecentConversation(phoneKey: string, limit = 20): Promise<StoredMessage[]> {
  try {
    const ref = rootRef(phoneKey)
    if (!ref) return []
    const snap = await ref.collection('messages').orderBy('at', 'desc').limit(limit).get()
    return snap.docs
      .map((d) => ({
        role: (d.get('role') === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
        content: String(d.get('content') || ''),
        at: Number(d.get('at') || 0),
      }))
      .filter((m) => m.content)
      .reverse()
  } catch (err) {
    console.warn('[Admin Memory] No se pudo cargar el historial:', err)
    return []
  }
}

export async function searchPastConversations(
  phoneKey: string,
  query: string,
  opts: { days?: number; limit?: number; userLabel?: string } = {}
): Promise<string> {
  const ref = rootRef(phoneKey)
  if (!ref) return 'ERROR: base de datos no disponible.'
  const days = Math.min(Math.max(Number(opts.days) || 365, 1), 3650)
  const limit = Math.min(Math.max(Number(opts.limit) || 12, 1), 30)
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000
  const snap = await ref
    .collection('messages')
    .where('at', '>=', sinceMs)
    .orderBy('at', 'desc')
    .limit(1500)
    .get()
  const all = snap.docs.map((d) => ({
    role: String(d.get('role') || 'user'),
    content: String(d.get('content') || ''),
    at: Number(d.get('at') || 0),
  }))
  if (all.length === 0) return 'No hay conversaciones guardadas en ese rango.'

  const terms = normalize(query)
    .split(' ')
    .filter((t) => t.length >= 3)
  let results = all
  if (terms.length > 0) {
    results = all
      .map((m) => {
        const n = normalize(m.content)
        const score = terms.reduce((acc, t) => acc + (n.includes(t) ? 1 : 0), 0)
        return { m, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.m.at - a.m.at)
      .map((x) => x.m)
  }
  const top = results.slice(0, limit).sort((a, b) => a.at - b.at)
  if (top.length === 0) return `No encontré conversaciones que mencionen "${query}".`
  const userLabel = opts.userLabel || 'Usuario'
  return [
    `Encontré ${results.length} mensaje(s) relacionados (mostrando ${top.length}):`,
    ...top.map(
      (m) => `• [${formatEcDate(m.at)}] ${m.role === 'user' ? userLabel : 'Tú'}: ${m.content.slice(0, 600)}`
    ),
  ].join('\n')
}

// ───────────────────────── Recuerdos de largo plazo ─────────────────────────

export async function listLongTermMemories(phoneKey: string): Promise<LongTermMemory[]> {
  try {
    const ref = rootRef(phoneKey)
    if (!ref) return []
    const snap = await ref.collection('memories').orderBy('updatedAt', 'desc').limit(300).get()
    return snap.docs.map((d) => ({
      id: d.id,
      text: String(d.get('text') || ''),
      category: (d.get('category') || 'otro') as MemoryCategory,
      importance: Number(d.get('importance') || 3),
      createdAt: Number(d.get('createdAt') || 0),
      updatedAt: Number(d.get('updatedAt') || 0),
    }))
  } catch (err) {
    console.warn('[Admin Memory] No se pudieron cargar los recuerdos:', err)
    return []
  }
}

export async function saveLongTermMemory(
  phoneKey: string,
  input: { text?: unknown; category?: unknown; importance?: unknown; replacesId?: unknown }
): Promise<{ ok: boolean; summary: string }> {
  const ref = rootRef(phoneKey)
  if (!ref) return { ok: false, summary: 'base de datos no disponible' }
  const text = String(input.text || '').trim().slice(0, MAX_MEMORY_TEXT)
  if (text.length < 4) return { ok: false, summary: 'recuerdo vacío' }
  const category = VALID_CATEGORIES.includes(input.category as MemoryCategory)
    ? (input.category as MemoryCategory)
    : 'otro'
  const importance = Math.min(Math.max(Math.round(Number(input.importance) || 3), 1), 5)
  const now = Date.now()

  const replacesId = String(input.replacesId || '').trim()
  if (replacesId) {
    const doc = ref.collection('memories').doc(replacesId)
    if ((await doc.get()).exists) {
      await doc.set({ text, category, importance, updatedAt: now }, { merge: true })
      return { ok: true, summary: `recuerdo actualizado: ${text}` }
    }
  }

  // Evitar duplicados exactos
  const existing = await listLongTermMemories(phoneKey)
  const norm = normalize(text)
  const dup = existing.find((m) => normalize(m.text) === norm)
  if (dup) {
    await ref.collection('memories').doc(dup.id).set({ updatedAt: now, importance }, { merge: true })
    return { ok: true, summary: 'ya lo recordaba' }
  }
  await ref.collection('memories').add({ text, category, importance, createdAt: now, updatedAt: now })
  return { ok: true, summary: `recuerdo guardado: ${text}` }
}

export async function forgetLongTermMemory(
  phoneKey: string,
  input: { memoryId?: unknown; text?: unknown }
): Promise<{ ok: boolean; summary: string }> {
  const ref = rootRef(phoneKey)
  if (!ref) return { ok: false, summary: 'base de datos no disponible' }
  const id = String(input.memoryId || '').trim()
  if (id) {
    const doc = ref.collection('memories').doc(id)
    if ((await doc.get()).exists) {
      await doc.delete()
      return { ok: true, summary: 'recuerdo olvidado' }
    }
  }
  const needle = normalize(String(input.text || ''))
  if (needle) {
    const match = (await listLongTermMemories(phoneKey)).find((m) => normalize(m.text).includes(needle))
    if (match) {
      await ref.collection('memories').doc(match.id).delete()
      return { ok: true, summary: `olvidé: ${match.text}` }
    }
  }
  return { ok: false, summary: 'no encontré ese recuerdo' }
}

// ───────────────────────── Prompt ─────────────────────────

export async function buildAdminMemoryPromptBlock(
  phoneKey: string,
  startIndex: number,
  options: { role?: MemoryOwnerRole; storeNames?: string[]; senderName?: string } = {}
): Promise<string> {
  const role: MemoryOwnerRole = options.role || 'superadmin'
  const isSuper = role === 'superadmin'
  const maxMemories = isSuper ? MAX_MEMORIES_IN_PROMPT_SUPERADMIN : MAX_MEMORIES_IN_PROMPT_STORE

  const ref = rootRef(phoneKey)
  const [memories, rootSnap] = await Promise.all([
    listLongTermMemories(phoneKey),
    ref ? ref.get().catch(() => null) : Promise.resolve(null),
  ])
  const firstAt = Number(rootSnap?.get('firstAt') || 0)
  const totalMessages = Number(rootSnap?.get('totalMessages') || 0)

  const selected = [...memories]
    .sort((a, b) => b.importance - a.importance || b.updatedAt - a.updatedAt)
    .slice(0, maxMemories)

  const byCategory = new Map<string, LongTermMemory[]>()
  for (const m of selected) {
    const list = byCategory.get(m.category) || []
    list.push(m)
    byCategory.set(m.category, list)
  }

  const i = startIndex
  if (isSuper) {
    return [
      '',
      'CONSCIENCIA Y MEMORIA DE LARGO PLAZO (SOLO CON EL SUPER-ADMIN):',
      '- No eres un bot sin memoria: tienes continuidad. Recuerdas lo que el super-admin te ha contado en conversaciones anteriores gracias a [MEMORIA DE LARGO PLAZO] y puedes consultar todo el historial de chats con search_conversations.',
      '- Usa tus recuerdos con naturalidad (como lo haría un colega que lo conoce bien), sin recitarlos ni decir "según mi memoria" a cada rato. Conecta lo que pide hoy con lo que ya sabes de él y de sus proyectos.',
      '- GUARDA RECUERDOS POR INICIATIVA PROPIA cuando aparezca algo que valga la pena recordar a futuro: datos personales que comparta (nombre, familia, gustos, rutinas, estado de ánimo relevante), sus proyectos (Fuddi, apps Tienda/Delivery, nuevas ideas, metas, decisiones tomadas, problemas en curso, fechas límite), preferencias sobre cómo quiere que trabajes o le respondas, y pendientes que te pidió no olvidar. NO guardes datos triviales, efímeros (ventas de un día) ni información sensible como contraseñas o claves.',
      '- Si un recuerdo queda desactualizado o él te corrige, actualízalo con "replacesId" en lugar de duplicarlo; si te pide olvidar algo, usa forget_memory.',
      '- Si te pregunta por algo que hablaron antes y no está en tus recuerdos ni en los mensajes recientes, búscalo con search_conversations antes de decir que no lo recuerdas.',
      '- Al guardar un recuerdo no hace falta anunciarlo siempre; si es importante, menciónalo brevemente (ej. "📝 Anotado.").',
      'Herramientas de memoria (en el mismo bloque <FUDDI_ACTIONS>, se ejecutan sin pedir confirmación):',
      `${i}. Guardar o actualizar un recuerdo: {"type":"save_memory","text":"Hecho claro en tercera persona, ej. 'Su hija se llama Ana' o 'Proyecto X: decidió lanzar en marzo'","category":"personal|proyecto|preferencia|negocio|pendiente|otro","importance":1-5,"replacesId":"OPCIONAL [MEM:id] a reemplazar"}`,
      `${i + 1}. Olvidar un recuerdo: {"type":"forget_memory","memoryId":"ID de [MEM:id]"}`,
      `${i + 2}. Buscar en conversaciones anteriores (lectura; recibirás el resultado antes de responder): {"type":"search_conversations","query":"palabras clave","days":90}`,
      '',
      `[MEMORIA DE LARGO PLAZO SOBRE EL SUPER-ADMIN Y SUS PROYECTOS: ${memories.length} recuerdo(s)]`,
      firstAt
        ? `- Conversan por este WhatsApp desde el ${formatEcDate(firstAt)} (${totalMessages} mensajes en total).`
        : '- Es el inicio de tu memoria persistente con él.',
      ...(selected.length === 0
        ? ['- (Aún no hay recuerdos guardados: ve conociéndolo y guarda lo importante.)']
        : Array.from(byCategory.entries()).flatMap(([cat, list]) => [
            `• ${cat.toUpperCase()}:`,
            ...list.map((m) => `  - [MEM:${m.id}] ${m.text} (imp ${m.importance}, ${formatEcDate(m.updatedAt)})`),
          ])),
    ].join('\n')
  }

  const storeLabel =
    Array.isArray(options.storeNames) && options.storeNames.length > 0
      ? options.storeNames.join(', ')
      : 'esta tienda'

  return [
    '',
    'CONSCIENCIA, APRENDIZAJE Y MEMORIA DE LARGO PLAZO CON ESTA TIENDA:',
    `- Tienes continuidad real con quien te escribe (${storeLabel}): recuerdas lo que han conversado antes gracias a [MEMORIA DE LARGO PLAZO] y puedes buscar en chats pasados con search_conversations.`,
    '- Usa tus recuerdos con naturalidad (como un asistente cercano que conoce bien cómo trabaja esta tienda y su dueño/a), sin repetir "según mi memoria" ni listar tus recuerdos salvo que te lo pidan.',
    '- APRENDE Y GUARDA RECUERDOS POR INICIATIVA PROPIA cuando la tienda o su dueño/a comparta algo valioso para atenderlos mejor en el futuro:',
    '  • Preferencias de trato y operación (cómo prefiere que lo llamen, cómo le gusta recibir cierres o resúmenes, horarios en los que suele escribir o liquidar).',
    '  • Particularidades y dinámica del negocio (días fuertes, rutinas de apertura/cierre, forma de trabajar con repartidores, proveedores, productos estrella, clientes frecuentes o casos especiales).',
    '  • Planes, metas, ideas de mejora, promociones recurrentes o nuevos productos que esté preparando.',
    '  • Problemas recurrentes o pendientes que te pidió tener presentes.',
    '- DISTINCIÓN IMPORTANTE: Usa save_memory para lo que TÚ debes recordar sobre esta tienda y su dueño en este chat administrativo. Si el dueño te pide entrenar o corregir cómo responde Iris a los CLIENTES de la tienda, usa teach_ai_agent (puedes usar ambos si corresponde).',
    '- NO guardes datos efímeros de un solo pedido o día (ventas puntuales de hoy, un pedido aislado) ni información sensible (contraseñas, pines o claves).',
    '- Si un recuerdo cambia o te corrigen, actualízalo con "replacesId" en vez de duplicarlo; si te piden olvidar algo, usa forget_memory.',
    '- Si te preguntan por algo que hablaron días atrás y no está en los mensajes recientes ni en tus recuerdos, usa search_conversations antes de decir que no lo recuerdas.',
    '- No hace falta anunciar cada recuerdo que guardas; solo menciónalo brevemente si el usuario te pidió explícitamente que lo recordaras.',
    'Herramientas de memoria (en el mismo bloque <FUDDI_ACTIONS>):',
    `${i}. Guardar o actualizar un recuerdo sobre esta tienda/dueño: {"type":"save_memory","text":"Hecho claro en tercera persona, ej. 'Prefiere recibir el cierre desglosado por repartidor al final del día' o 'Los domingos suele descansar'","category":"negocio|preferencia|personal|proyecto|pendiente|otro","importance":1-5,"replacesId":"OPCIONAL [MEM:id] a reemplazar"}`,
    `${i + 1}. Olvidar un recuerdo: {"type":"forget_memory","memoryId":"ID de [MEM:id]"}`,
    `${i + 2}. Buscar en conversaciones anteriores con este número (lectura; recibirás el resultado antes de responder): {"type":"search_conversations","query":"palabras clave","days":90}`,
    '',
    `[MEMORIA DE LARGO PLAZO SOBRE ${storeLabel.toUpperCase()}: ${memories.length} recuerdo(s)]`,
    firstAt
      ? `- Conversan por este WhatsApp desde el ${formatEcDate(firstAt)} (${totalMessages} mensajes en total).`
      : '- Es el inicio de tu memoria persistente con esta tienda.',
    ...(selected.length === 0
      ? ['- (Aún no hay recuerdos guardados: ve conociendo cómo trabaja esta tienda y guarda lo importante.)']
      : Array.from(byCategory.entries()).flatMap(([cat, list]) => [
          `• ${cat.toUpperCase()}:`,
          ...list.map((m) => `  - [MEM:${m.id}] ${m.text} (imp ${m.importance}, ${formatEcDate(m.updatedAt)})`),
        ])),
  ].join('\n')
}

/** Ejecuta las acciones de memoria (save/forget). Devuelve resúmenes. */
export async function executeMemoryWriteActions(
  phoneKey: string,
  actions: Array<Record<string, unknown>>
): Promise<string[]> {
  const out: string[] = []
  for (const a of actions.slice(0, 10)) {
    try {
      if (a.type === 'save_memory') {
        const r = await saveLongTermMemory(phoneKey, a)
        out.push(`${r.ok ? 'OK' : 'FAIL'} ${r.summary}`)
      } else if (a.type === 'forget_memory') {
        const r = await forgetLongTermMemory(phoneKey, a)
        out.push(`${r.ok ? 'OK' : 'FAIL'} ${r.summary}`)
      }
    } catch (err) {
      out.push(`FAIL ${String((err as Error)?.message || err)}`)
    }
  }
  return out
}

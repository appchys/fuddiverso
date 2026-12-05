import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminDb } from '@/lib/firebase-admin'

const COLLECTION = 'scheduledWhatsAppMessages'

export interface ScheduledWhatsAppMessage {
  id: string
  phone: string
  recipientName?: string
  text: string
  fromBusinessId: string
  sendAtMillis: number
  sendAtIso: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled'
  createdByPhone?: string
  notifySenderOnSent?: boolean
  attempts: number
  lastError?: string | null
  sentAtMillis?: number | null
}

function normalizeEcuadorPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('593') && digits.length >= 11) return '0' + digits.slice(3)
  if (digits.startsWith('9') && digits.length === 9) return '0' + digits
  return digits
}

function normalizeSearch(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Parsea una fecha/hora ISO. Si no incluye offset de zona horaria, asume Ecuador (-05:00).
 */
export function parseEcuadorDateTime(raw: string): { millis: number; iso: string } | null {
  const clean = String(raw || '').trim()
  if (!clean) return null
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(clean)
  const normalized = hasTz ? clean : `${clean.replace(' ', 'T')}-05:00`
  const d = new Date(normalized)
  if (Number.isNaN(d.getTime())) return null
  return { millis: d.getTime(), iso: normalized }
}

export function formatEcuadorDateTime(millis: number): string {
  try {
    return new Intl.DateTimeFormat('es-EC', {
      timeZone: 'America/Guayaquil',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(millis))
  } catch {
    return new Date(millis).toISOString()
  }
}

/**
 * Resuelve un destinatario a teléfono real: acepta número directo, nombre de tienda o nombre de cliente.
 */
export async function resolveScheduledRecipient(
  target: string
): Promise<{ ok: true; phone: string; recipientName?: string } | { ok: false; error: string }> {
  const clean = String(target || '').trim()
  if (!clean) return { ok: false, error: 'Destinatario vacío' }

  const normDigits = normalizeEcuadorPhone(clean)
  if (normDigits.length >= 9 && /^[\d+\-\s()]+$/.test(clean)) {
    return { ok: true, phone: normDigits }
  }

  const db = ensureAdminDb()
  if (!db) return { ok: false, error: 'Base de datos no disponible' }

  const needle = normalizeSearch(clean)
  if (needle.length < 2) {
    return { ok: false, error: `No pude identificar el destinatario "${clean}". Indícame el número de teléfono.` }
  }

  // 1. Buscar en tiendas (businesses)
  try {
    const bizSnap = await db.collection('businesses').get()
    for (const docSnap of bizSnap.docs) {
      const data = docSnap.data() || {}
      const name = String(data.name || '').trim()
      const username = String(data.username || '').trim()
      if (
        (name && normalizeSearch(name).includes(needle)) ||
        (username && normalizeSearch(username) === needle)
      ) {
        const candidates: string[] = [
          ...(Array.isArray(data.whatsappNotificationPhones) ? data.whatsappNotificationPhones : []),
          data.whatsapp,
          data.phone,
        ].filter((p: any) => typeof p === 'string' && p.trim())
        for (const p of candidates) {
          const norm = normalizeEcuadorPhone(p)
          if (norm.length >= 9) {
            return { ok: true, phone: norm, recipientName: name || username }
          }
        }
      }
    }
  } catch (err) {
    console.warn('[Scheduled WA] Error buscando tienda:', err)
  }

  // 2. Buscar en clientes (clients)
  try {
    const clientsSnap = await db.collection('clients').limit(400).get()
    for (const docSnap of clientsSnap.docs) {
      const data = docSnap.data() || {}
      const name = String(data.nombres || data.name || '').trim()
      if (name && normalizeSearch(name).includes(needle)) {
        const norm = normalizeEcuadorPhone(String(data.celular || data.phone || ''))
        if (norm.length >= 9) {
          return { ok: true, phone: norm, recipientName: name }
        }
      }
    }
  } catch (err) {
    console.warn('[Scheduled WA] Error buscando cliente:', err)
  }

  return {
    ok: false,
    error: `No encontré un número de WhatsApp para "${clean}". Dime el número exacto de teléfono.`,
  }
}

export async function createScheduledWhatsAppMessage(params: {
  target: string
  text: string
  sendAtIso: string
  fromBusinessId?: string
  createdByPhone?: string
  notifySenderOnSent?: boolean
}): Promise<{ ok: boolean; id?: string; summary: string }> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, summary: 'Base de datos no disponible' }

  const text = String(params.text || '').trim()
  if (!text || text.length > 4000) {
    return { ok: false, summary: 'El mensaje debe tener entre 1 y 4000 caracteres' }
  }

  const parsedTime = parseEcuadorDateTime(params.sendAtIso)
  if (!parsedTime) {
    return {
      ok: false,
      summary: `Fecha/hora inválida "${params.sendAtIso}". Usa formato ISO (ej. 2026-12-05T09:00:00-05:00).`,
    }
  }

  if (parsedTime.millis < Date.now() - 60_000) {
    return {
      ok: false,
      summary: `La hora indicada (${formatEcuadorDateTime(parsedTime.millis)}) ya pasó. Indica una fecha/hora futura.`,
    }
  }

  const recipient = await resolveScheduledRecipient(params.target)
  if (!recipient.ok) {
    return { ok: false, summary: recipient.error }
  }

  const fromBusinessId = String(params.fromBusinessId || '').trim() || '__fuddi_admin__'

  const ref = await db.collection(COLLECTION).add({
    phone: recipient.phone,
    recipientName: recipient.recipientName || null,
    text,
    fromBusinessId,
    sendAtMillis: parsedTime.millis,
    sendAtIso: parsedTime.iso,
    status: 'pending',
    createdByPhone: params.createdByPhone ? normalizeEcuadorPhone(params.createdByPhone) : null,
    notifySenderOnSent: Boolean(params.notifySenderOnSent),
    attempts: 0,
    lastError: null,
    sentAtMillis: null,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  })

  const who = recipient.recipientName
    ? `${recipient.recipientName} (${recipient.phone})`
    : recipient.phone
  return {
    ok: true,
    id: ref.id,
    summary: `Mensaje programado para ${who} el ${formatEcuadorDateTime(parsedTime.millis)} (ID: ${ref.id})`,
  }
}

export async function listPendingScheduledWhatsAppMessages(
  limit = 20
): Promise<ScheduledWhatsAppMessage[]> {
  const db = ensureAdminDb()
  if (!db) return []

  const snap = await db
    .collection(COLLECTION)
    .where('status', '==', 'pending')
    .limit(Math.max(1, Math.min(limit * 2, 100)))
    .get()

  return snap.docs
    .map((d) => {
      const data = d.data() || {}
      return {
        id: d.id,
        phone: String(data.phone || ''),
        recipientName: typeof data.recipientName === 'string' ? data.recipientName : undefined,
        text: String(data.text || ''),
        fromBusinessId: String(data.fromBusinessId || '__fuddi_admin__'),
        sendAtMillis: Number(data.sendAtMillis || 0),
        sendAtIso: String(data.sendAtIso || ''),
        status: data.status || 'pending',
        createdByPhone: typeof data.createdByPhone === 'string' ? data.createdByPhone : undefined,
        notifySenderOnSent: Boolean(data.notifySenderOnSent),
        attempts: Number(data.attempts || 0),
        lastError: data.lastError ?? null,
        sentAtMillis: typeof data.sentAtMillis === 'number' ? data.sentAtMillis : null,
      } as ScheduledWhatsAppMessage
    })
    .sort((a, b) => a.sendAtMillis - b.sendAtMillis)
    .slice(0, limit)
}

export async function cancelScheduledWhatsAppMessage(
  messageId: string
): Promise<{ ok: boolean; summary: string }> {
  const db = ensureAdminDb()
  if (!db) return { ok: false, summary: 'Base de datos no disponible' }

  const id = String(messageId || '').trim()
  if (!id) return { ok: false, summary: 'ID de mensaje programado requerido' }

  const ref = db.collection(COLLECTION).doc(id)
  const snap = await ref.get()
  if (!snap.exists) {
    return { ok: false, summary: `No encontré el mensaje programado ${id}` }
  }
  const data = snap.data() || {}
  if (data.status !== 'pending') {
    return {
      ok: false,
      summary: `El mensaje ${id} ya no está pendiente (estado actual: ${data.status})`,
    }
  }

  await ref.update({
    status: 'cancelled',
    updatedAt: FieldValue.serverTimestamp(),
  })

  const who = data.recipientName ? `${data.recipientName} (${data.phone})` : data.phone
  return {
    ok: true,
    summary: `Mensaje programado para ${who} (${formatEcuadorDateTime(Number(data.sendAtMillis || 0))}) cancelado`,
  }
}

// ============================================================================
// Despachador periódico (corre en whatsapp-worker/server.ts cada 30s)
// ============================================================================

let processingDue = false

export async function processDueScheduledWhatsAppMessages(): Promise<{
  checked: number
  sent: number
  failed: number
}> {
  if (processingDue) return { checked: 0, sent: 0, failed: 0 }
  const db = ensureAdminDb()
  if (!db) return { checked: 0, sent: 0, failed: 0 }

  processingDue = true
  let checked = 0
  let sent = 0
  let failed = 0

  try {
    const snap = await db
      .collection(COLLECTION)
      .where('status', '==', 'pending')
      .limit(30)
      .get()

    if (snap.empty) return { checked: 0, sent: 0, failed: 0 }

    const nowMs = Date.now()
    const dueDocs = snap.docs
      .filter((d) => Number(d.data()?.sendAtMillis || 0) <= nowMs)
      .sort((a, b) => Number(a.data()?.sendAtMillis || 0) - Number(b.data()?.sendAtMillis || 0))

    if (dueDocs.length === 0) return { checked: snap.size, sent: 0, failed: 0 }

    const waMod = await import('@/lib/whatsapp-baileys-manager')
    const manager = waMod.getWhatsAppBaileysManager()

    for (const docSnap of dueDocs) {
      checked += 1
      const ref = docSnap.ref

      // Reclamar atómicamente para evitar envíos duplicados
      const claimed = await db
        .runTransaction(async (tx) => {
          const fresh = await tx.get(ref)
          if (!fresh.exists) return null
          const d = fresh.data() || {}
          if (d.status !== 'pending' || Number(d.sendAtMillis || 0) > Date.now()) return null
          tx.update(ref, {
            status: 'sending',
            updatedAt: FieldValue.serverTimestamp(),
          })
          return d
        })
        .catch(() => null)

      if (!claimed) continue

      const phone = String(claimed.phone || '').trim()
      const text = String(claimed.text || '').trim()
      const fromBusinessId = String(claimed.fromBusinessId || '').trim() || waMod.ADMIN_WHATSAPP_SESSION_ID
      const attempts = Number(claimed.attempts || 0) + 1
      const createdByPhone = typeof claimed.createdByPhone === 'string' ? claimed.createdByPhone : ''
      const notifySenderOnSent = Boolean(claimed.notifySenderOnSent)
      const who = claimed.recipientName ? `${claimed.recipientName} (${phone})` : phone

      try {
        const res = await manager.sendOutgoingMessage(
          fromBusinessId,
          '',
          phone,
          text,
          `sched_${docSnap.id}`
        )

        if (res.ok) {
          sent += 1
          await ref.update({
            status: 'sent',
            attempts,
            sentAtMillis: Date.now(),
            lastError: null,
            updatedAt: FieldValue.serverTimestamp(),
          })
          console.log(`[Scheduled WA] Enviado id=${docSnap.id} to=${phone} via=${fromBusinessId}`)

          if (notifySenderOnSent && createdByPhone) {
            await manager
              .sendOutgoingMessage(
                waMod.ADMIN_WHATSAPP_SESSION_ID,
                '',
                createdByPhone,
                `✅ *Mensaje programado enviado* a ${who}:\n"${text.slice(0, 300)}"`,
                `sched_ack_${docSnap.id}`
              )
              .catch(() => {})
          }
        } else {
          const errMsg = res.error || 'Error enviando mensaje'
          const permanentFail = attempts >= 3
          if (permanentFail) failed += 1
          await ref.update({
            status: permanentFail ? 'failed' : 'pending',
            attempts,
            lastError: errMsg.slice(0, 300),
            updatedAt: FieldValue.serverTimestamp(),
          })
          console.warn(
            `[Scheduled WA] Fallo intento ${attempts}/3 id=${docSnap.id} to=${phone}: ${errMsg}`
          )
          if (permanentFail && createdByPhone) {
            await manager
              .sendOutgoingMessage(
                waMod.ADMIN_WHATSAPP_SESSION_ID,
                '',
                createdByPhone,
                `⚠️ *No se pudo enviar tu mensaje programado* a ${who} tras 3 intentos.\nMotivo: ${errMsg}`,
                `sched_fail_${docSnap.id}`
              )
              .catch(() => {})
          }
        }
      } catch (err: any) {
        const errMsg = String(err?.message || err).slice(0, 300)
        const permanentFail = attempts >= 3
        if (permanentFail) failed += 1
        await ref
          .update({
            status: permanentFail ? 'failed' : 'pending',
            attempts,
            lastError: errMsg,
            updatedAt: FieldValue.serverTimestamp(),
          })
          .catch(() => {})
      }
    }
  } catch (err) {
    console.warn('[Scheduled WA] Error procesando mensajes programados:', err)
  } finally {
    processingDue = false
  }

  return { checked, sent, failed }
}

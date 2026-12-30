import http from 'node:http'
import crypto from 'node:crypto'
import { URL } from 'node:url'
import { getWhatsAppBaileysManager } from '@/lib/whatsapp-baileys-manager'
import { processDueScheduledWhatsAppMessages } from '@/lib/scheduled-whatsapp-messages'
import { runPeriodicAiInsightsTick } from '@/lib/ai-agent-insights'
import {
  runOpeningMenuCheckTick,
  sendOpeningMenuCheckToBusiness,
} from '@/lib/store-auto-messages'

const PORT = Number(process.env.PORT || 3005)
const HOST = process.env.HOST || '127.0.0.1'
const WORKER_SECRET = String(process.env.WHATSAPP_WORKER_SECRET || '').trim()

if (!WORKER_SECRET || WORKER_SECRET.length < 32) {
  console.error('[Baileys Worker] FATAL: WHATSAPP_WORKER_SECRET debe estar configurado (>= 32 caracteres).')
  process.exit(1)
}

function isAuthorized(req: http.IncomingMessage): boolean {
  const provided = String(req.headers['x-worker-secret'] || '').trim()
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(WORKER_SECRET)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown) {
  const body = JSON.stringify(data)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > 512 * 1024) {
        reject(new Error('Body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

const manager = getWhatsAppBaileysManager()

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    const pathname = reqUrl.pathname

    if (req.method === 'GET' && pathname === '/health') {
      if (!isAuthorized(req)) {
        return sendJson(res, 200, { ok: true })
      }
      const mem = process.memoryUsage()
      return sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        version: manager.version,
        memoryMB: {
          rss: Math.round(mem.rss / 1024 / 1024),
          heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
          heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
        },
        sessions: manager.getActiveSessionsSummary(),
      })
    }

    if (!isAuthorized(req)) {
      return sendJson(res, 401, { error: 'Unauthorized' })
    }

    if (pathname === '/bridge' || pathname === '/api/whatsapp/bridge') {
      if (req.method === 'GET') {
        const businessId = reqUrl.searchParams.get('businessId')?.trim() || ''
        const hold = reqUrl.searchParams.get('hold') === 'true'
        if (!businessId) {
          return sendJson(res, 400, { error: 'businessId es requerido' })
        }
        const state = await manager.getStateAsync(businessId, hold ? 8000 : 0)
        return sendJson(res, 200, state)
      }

      if (req.method === 'POST') {
        const body = await readJsonBody(req)
        const action = String(body?.action || '').trim()
        const businessId = String(body?.businessId || '').trim()

        if (!businessId) {
          return sendJson(res, 400, { error: 'businessId es requerido' })
        }

        if (action === 'connect' || action === 'pair-code') {
          const pairingPhone = String(body?.pairingPhone || '').trim()
          const state = await manager.connect(businessId, {
            pairingPhone: pairingPhone || undefined,
            waitMs: 12000,
          })
          return sendJson(res, 200, state)
        }

        if (action === 'disconnect') {
          const logout = body?.logout !== false
          const state = await manager.disconnect(businessId, logout)
          return sendJson(res, 200, state)
        }

        if (action === 'send') {
          const docId = String(body?.docId || '').trim()
          const phone = String(body?.phone || '').trim()
          const text = String(body?.text || '').trim()
          const mediaUrl = String(body?.mediaUrl || '').trim() || undefined
          const mediaType =
            body?.mediaType === 'sticker' || body?.mediaType === 'image'
              ? (body.mediaType as 'sticker' | 'image')
              : undefined
          const replyId = String(body?.replyId || `web_${Date.now()}`).trim()
          const linkPreview =
            body && Object.prototype.hasOwnProperty.call(body, 'linkPreview')
              ? body.linkPreview
              : undefined
          const quotedMessage =
            body?.quotedMessage && typeof body.quotedMessage === 'object'
              ? {
                  id: String(body.quotedMessage.id || '').trim(),
                  waMsgId: String(body.quotedMessage.waMsgId || '').trim() || undefined,
                  text: String(body.quotedMessage.text || '').trim().slice(0, 300),
                  fromMe: Boolean(body.quotedMessage.fromMe),
                  mediaType: String(body.quotedMessage.mediaType || '').trim() || undefined,
                }
              : undefined

          const result = await manager.sendOutgoingMessage(
            businessId,
            docId,
            phone,
            text,
            replyId,
            linkPreview,
            mediaUrl,
            mediaType,
            quotedMessage
          )
          return sendJson(res, 200, result)
        }

        if (action === 'react') {
          const docId = String(body?.docId || '').trim()
          const phone = String(body?.phone || '').trim()
          const messageId = String(body?.messageId || '').trim()
          const fromMe = Boolean(body?.fromMe)
          const emoji = String(body?.emoji || '').trim()

          const result = await manager.sendReaction(
            businessId,
            docId,
            phone,
            messageId,
            fromMe,
            emoji
          )
          return sendJson(res, 200, result)
        }

        if (action === 'mark-read') {
          const docId = String(body?.docId || '').trim()
          const phone = String(body?.phone || '').trim()
          const messageIds = Array.isArray(body?.messageIds)
            ? body.messageIds.map((id: any) => String(id || '').trim()).filter(Boolean)
            : undefined

          const result = await manager.markConversationAsRead(
            businessId,
            docId,
            phone,
            messageIds
          )
          return sendJson(res, 200, result)
        }

        if (action === 'subscribe-presence') {
          const docId = String(body?.docId || '').trim()
          const phone = String(body?.phone || '').trim()
          const result = await manager.subscribeContactPresence(businessId, docId, phone)
          return sendJson(res, 200, result)
        }

        if (action === 'notify-store-order') {
          const targetBusinessId = String(body?.targetBusinessId || body?.businessId || '').trim()
          const orderId = String(body?.orderId || '').trim()
          const orderData =
            body?.orderData && typeof body.orderData === 'object' ? body.orderData : undefined
          const result = await manager.notifyStoreNewOrderViaAdminWhatsApp({
            businessId: targetBusinessId,
            orderId,
            orderData,
          })
          return sendJson(res, 200, result)
        }

        if (action === 'send-opening-menu-check') {
          const targetBusinessId = String(body?.targetBusinessId || '').trim()
          if (!targetBusinessId) {
            return sendJson(res, 400, { error: 'targetBusinessId es requerido' })
          }
          const trigger =
            body?.trigger === 'test' || body?.trigger === 'auto' ? body.trigger : 'manual'
          const testPhone = String(body?.testPhone || '').trim() || undefined
          const result = await sendOpeningMenuCheckToBusiness({
            businessId: targetBusinessId,
            trigger,
            testPhone,
            force: Boolean(body?.force),
          })
          return sendJson(res, 200, result)
        }

        if (action === 'run-opening-menu-tick') {
          const forceAllToday = Boolean(body?.forceAllToday)
          const result = await runOpeningMenuCheckTick({ forceAllToday })
          return sendJson(res, 200, { ok: true, ...result })
        }

        if (action === 'publish-status') {
          const text = String(body?.text || '').trim()
          const url = String(body?.url || '').trim() || undefined
          const backgroundColor = String(body?.backgroundColor || '').trim() || undefined
          const font = typeof body?.font === 'number' ? body.font : undefined
          const linkPreview =
            body && Object.prototype.hasOwnProperty.call(body, 'linkPreview')
              ? body.linkPreview
              : undefined

          const result = await manager.publishStatus(businessId, {
            text,
            url,
            linkPreview,
            backgroundColor,
            font,
          })
          return sendJson(res, 200, result)
        }

        if (action === 'check-whatsapp') {
          const phone = String(body?.phone || '').trim()
          if (!phone) {
            return sendJson(res, 400, { error: 'phone es requerido' })
          }
          const result = await manager.checkPhoneOnWhatsApp(phone, businessId)
          return sendJson(res, 200, result)
        }

        if (action === 'refresh-profile-pic') {
          const docId = String(body?.docId || '').trim()
          const phone = String(body?.phone || '').trim() || undefined
          const force = Boolean(body?.force)
          if (!docId) {
            return sendJson(res, 400, { error: 'docId es requerido' })
          }
          const result = await manager.refreshConversationProfilePicture({
            businessId,
            docId,
            phone,
            force,
          })
          return sendJson(res, 200, result)
        }

        return sendJson(res, 400, { error: 'Acción no soportada' })
      }
    }

    return sendJson(res, 404, { error: 'Not Found' })
  } catch (err: any) {
    console.error('[Baileys Worker] Error HTTP:', err)
    return sendJson(res, 500, {
      error: err?.message || 'Error interno en worker de WhatsApp',
    })
  }
})

server.listen(PORT, HOST, async () => {
  console.log(`[Baileys Worker] Escuchando en http://${HOST}:${PORT} (v${manager.version})`)
  const autoConnected = await manager.autoConnectRegisteredBusinesses()
  console.log(
    `[Baileys Worker] Negocios auto-conectados al iniciar (${autoConnected.length}): ${autoConnected.join(', ') || 'ninguno'}`
  )
  // Revisar mensajes programados pendientes poco después de iniciar
  setTimeout(() => {
    void processDueScheduledWhatsAppMessages()
  }, 15_000).unref()
  // Revisar mensajes automáticos de apertura/menú a tiendas destacadas poco después de iniciar
  setTimeout(() => {
    void runOpeningMenuCheckTick()
  }, 25_000).unref()
})

// Despachador de mensajes programados de WhatsApp cada 30 segundos
const scheduledDispatcher = setInterval(() => {
  void processDueScheduledWhatsAppMessages()
}, 30_000)

// Despachador de mensajes automáticos de apertura y resumen de platos a tiendas destacadas (cada 2 minutos)
const openingMenuDispatcher = setInterval(() => {
  void runOpeningMenuCheckTick()
}, 2 * 60_000)

// Auditoría post-cierre de conversaciones sin venta y Resumen Diario de Iris (cada 5 minutos)
const aiInsightsScheduler = setInterval(() => {
  void runPeriodicAiInsightsTick()
}, 5 * 60_000)

const MAX_RSS_MB = Number(process.env.WORKER_MAX_RSS_MB || 520)

// Watchdog cada 60s para recuperar sesiones caídas por errores de red transitorios
// y reiniciar limpiamente el worker si el consumo de RAM supera el umbral seguro (evita swap thrashing en e2-micro)
const watchdog = setInterval(() => {
  const rssMB = Math.round(process.memoryUsage().rss / 1024 / 1024)
  if (rssMB >= MAX_RSS_MB) {
    console.warn(
      `[Baileys Worker] Uso de memoria alto (${rssMB} MB >= ${MAX_RSS_MB} MB). Reiniciando limpiamente...`
    )
    clearInterval(watchdog)
    clearInterval(scheduledDispatcher)
    clearInterval(openingMenuDispatcher)
    clearInterval(aiInsightsScheduler)
    try {
      manager.shutdownForUpgrade()
    } catch {
      // Ignorar
    }
    server.close(() => process.exit(1))
    setTimeout(() => process.exit(1), 5000).unref()
    return
  }
  void manager.reconnectIdleSessions()
}, 60_000)

function shutdown(signal: string) {
  console.log(`[Baileys Worker] Recibido ${signal}, cerrando limpiamente...`)
  clearInterval(watchdog)
  clearInterval(scheduledDispatcher)
  clearInterval(openingMenuDispatcher)
  clearInterval(aiInsightsScheduler)
  try {
    manager.shutdownForUpgrade()
  } catch {
    // Ignorar
  }
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

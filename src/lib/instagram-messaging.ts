import crypto from 'crypto'
import { cacheExternalProfilePictureToStorage, ensureAdminDb } from '@/lib/firebase-admin'
import { getEcuadorDate, isStoreOpen } from '@/lib/store-utils'
import {
  evaluateAndGenerateAutoAiReply,
  getAiAgentConfig,
  settleAiOrderBeforeSend,
} from '@/lib/ai-chat-agent'
import { evaluateChatAiPause, findActiveHumanReplyInHistory } from '@/lib/ai-pause-utils'
import { sanitizeOutgoingAiReply } from '@/lib/iris-text-utils'
import { updateAiAgentLogOutcome } from '@/lib/ai-agent-logs'
import { processChatImageReceiptForBusiness } from '@/lib/ai-receipt-validator'
import { processChatAudioTranscriptionForBusiness } from '@/lib/ai-audio-transcriber'

export interface InstagramConnectionInfo {
  status: 'connected' | 'disconnected'
  instagramAccountId: string | null
  instagramUsername: string | null
  accessToken?: string | null
  tokenExpiresAtMillis?: number | null
  updatedAtMillis: number
}

const MAX_RECENT_MESSAGES = 8
const MAX_CHAT_HISTORY = 60

export function verifyInstagramWebhookSignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  // Meta firma los webhooks con el App Secret de la App Principal (META_APP_SECRET),
  // que es diferente al Instagram App Secret usado en OAuth.
  const metaAppSecret = process.env.META_APP_SECRET?.trim()
  if (!metaAppSecret) return true
  if (!signatureHeader) return false

  const expected =
    'sha256=' +
    crypto.createHmac('sha256', metaAppSecret).update(rawBody, 'utf8').digest('hex')

  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHeader))
  } catch {
    return false
  }
}

function isWithinAutoReplySchedule(
  daysOfWeek: number[],
  startTime: string,
  endTime: string,
  now: Date = new Date()
): boolean {
  const parseHHMM = (val: string): number | null => {
    const match = String(val || '').trim().match(/^(\d{1,2}):(\d{2})$/)
    if (!match) return null
    const h = parseInt(match[1], 10)
    const m = parseInt(match[2], 10)
    if (h < 0 || h > 23 || m < 0 || m > 59) return null
    return h * 60 + m
  }
  const startMin = parseHHMM(startTime)
  const endMin = parseHHMM(endTime)
  if (startMin === null || endMin === null) return false

  const { dayOfWeekIndex, hours, minutes } = getEcuadorDate(now)
  const normalizedHours = hours === 24 ? 0 : hours
  const nowMin = normalizedHours * 60 + minutes
  const activeDays =
    Array.isArray(daysOfWeek) && daysOfWeek.length > 0 ? daysOfWeek : [0, 1, 2, 3, 4, 5, 6]

  if (startMin <= endMin) {
    return activeDays.includes(dayOfWeekIndex) && nowMin >= startMin && nowMin <= endMin
  }
  const prevDayIndex = (dayOfWeekIndex + 6) % 7
  if (nowMin >= startMin) return activeDays.includes(dayOfWeekIndex)
  if (nowMin <= endMin) return activeDays.includes(prevDayIndex)
  return false
}

const PROFILE_PIC_REFRESH_MS = 24 * 60 * 60 * 1000
const PROFILE_PIC_RETRY_EMPTY_MS = 6 * 60 * 60 * 1000

export async function fetchInstagramUserProfile(
  igUserId: string,
  accessToken: string
): Promise<{ name?: string; username?: string; profilePic?: string } | null> {
  try {
    const url = `https://graph.instagram.com/v21.0/${encodeURIComponent(
      igUserId
    )}?fields=name,username,profile_pic&access_token=${encodeURIComponent(accessToken)}`
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) return null
    const data = await res.json()
    return {
      name: typeof data?.name === 'string' ? data.name : undefined,
      username: typeof data?.username === 'string' ? data.username : undefined,
      profilePic: typeof data?.profile_pic === 'string' && data.profile_pic.trim()
        ? data.profile_pic.trim()
        : undefined,
    }
  } catch {
    return null
  }
}

export async function refreshInstagramConversationProfilePicture(params: {
  businessId: string
  docId: string
  igUserId?: string
  force?: boolean
}): Promise<{ ok: boolean; profilePictureUrl?: string | null }> {
  const { businessId, docId, force = false } = params
  const db = ensureAdminDb()
  if (!db || !businessId || !docId) return { ok: false }

  const docRef = db
    .collection('businesses')
    .doc(businessId)
    .collection('whatsappPending')
    .doc(docId)

  const [connSnap, convSnap] = await Promise.all([
    db.collection('businesses').doc(businessId).collection('instagramConnection').doc('status').get(),
    docRef.get(),
  ])

  const accessToken = String(connSnap.data()?.accessToken || '').trim()
  if (!accessToken || connSnap.data()?.status !== 'connected') {
    return { ok: false }
  }

  const existing = convSnap.exists ? convSnap.data() || {} : {}
  const existingPic = typeof existing.profilePictureUrl === 'string' && existing.profilePictureUrl.trim()
    ? existing.profilePictureUrl.trim()
    : null
  const lastUpdated = Number(existing.profilePictureUpdatedAtMillis || 0)
  const ttl = existingPic ? PROFILE_PIC_REFRESH_MS : PROFILE_PIC_RETRY_EMPTY_MS

  if (!force && lastUpdated > 0 && Date.now() - lastUpdated < ttl) {
    return { ok: true, profilePictureUrl: existingPic }
  }

  const cleanIgUserId = String(
    params.igUserId || existing.instagramSenderId || docId.replace(/^ig:/, '')
  )
    .replace(/^ig:/, '')
    .trim()
  if (!cleanIgUserId) return { ok: false }

  const profile = await fetchInstagramUserProfile(cleanIgUserId, accessToken)
  const nowMs = Date.now()
  let storedUrl: string | null = existingPic

  if (profile?.profilePic) {
    const uploaded = await cacheExternalProfilePictureToStorage({
      businessId,
      docId,
      sourceUrl: profile.profilePic,
    })
    if (uploaded) {
      storedUrl = uploaded
    }
  }

  const updatePayload: Record<string, any> = {
    profilePictureUpdatedAtMillis: nowMs,
  }
  if (storedUrl) {
    updatePayload.profilePictureUrl = storedUrl
  }
  if (profile?.username && !existing.instagramUsername) {
    updatePayload.instagramUsername = profile.username
  }
  if (profile?.name && !existing.displayName) {
    updatePayload.displayName = profile.name
  }

  await docRef.set(updatePayload, { merge: true }).catch(() => {})
  return { ok: true, profilePictureUrl: storedUrl }
}

export async function sendInstagramDirectMessage(params: {
  businessId: string
  docId?: string
  recipientId: string
  text: string
  mediaUrl?: string | null
  sourceOverride?: string
}): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const { businessId, recipientId, text, mediaUrl } = params
  const cleanText = String(text || '').trim()
  const cleanMediaUrl = String(mediaUrl || '').trim()
  const cleanRecipientId = String(recipientId || '').replace(/^ig:/, '').trim()

  if (!businessId || !cleanRecipientId) {
    return { ok: false, error: 'Faltan businessId o recipientId de Instagram' }
  }
  if (!cleanText && !cleanMediaUrl) {
    return { ok: false, error: 'El mensaje no puede estar vacío' }
  }

  const db = ensureAdminDb()
  if (!db) return { ok: false, error: 'Base de datos no disponible' }

  const connSnap = await db
    .collection('businesses')
    .doc(businessId)
    .collection('instagramConnection')
    .doc('status')
    .get()

  if (!connSnap.exists) {
    return { ok: false, error: 'Instagram no está conectado para esta tienda.' }
  }
  const connData = connSnap.data() || {}
  const accessToken = String(connData.accessToken || '').trim()
  if (connData.status !== 'connected' || !accessToken) {
    return { ok: false, error: 'Token de Instagram no válido o desconectado.' }
  }

  const messagePayload: Record<string, any> = cleanMediaUrl
    ? {
        attachment: {
          type: 'image',
          payload: { url: cleanMediaUrl },
        },
      }
    : { text: cleanText }

  try {
    const graphRes = await fetch(
      `https://graph.instagram.com/v21.0/me/messages?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipient: { id: cleanRecipientId },
          message: messagePayload,
        }),
      }
    )

    const graphData = await graphRes.json().catch(() => ({}))
    if (!graphRes.ok) {
      const apiErr =
        graphData?.error?.message || `Error HTTP ${graphRes.status} enviando mensaje a Instagram`
      return { ok: false, error: apiErr }
    }

    const sentMsgId = String(graphData?.message_id || `ig_out_${Date.now()}`)
    const nowMs = Date.now()
    const resolvedDocId = String(params.docId || `ig:${cleanRecipientId}`).trim()

    // Registrar el mensaje saliente en la conversación unificada
    const docRef = db
      .collection('businesses')
      .doc(businessId)
      .collection('whatsappPending')
      .doc(resolvedDocId)

    const existingSnap = await docRef.get().catch(() => null)
    const existing = existingSnap?.exists ? existingSnap.data() || {} : {}
    const prevHistory: any[] = Array.isArray(existing.chatHistory) ? existing.chatHistory : []

    const isHumanInstagramReply =
      !params.sourceOverride || params.sourceOverride === 'instagram'
    const aiCfgForPause = isHumanInstagramReply
      ? await getAiAgentConfig(businessId).catch(() => null)
      : null
    const manualPauseMinutes = Number(aiCfgForPause?.pauseOnHumanReplyMinutes || 0)
    const keepIndefiniteAdminPause =
      existing?.aiPaused === true &&
      !Number(existing?.aiPausedUntilMillis || 0) &&
      existing?.aiPausedBy === 'whatsapp_admin_bot'

    const outgoingEntry = {
      id:
        params.sourceOverride === 'ai_agent'
          ? `ai_${sentMsgId}`
          : params.sourceOverride === 'auto_reply'
          ? `auto_${sentMsgId}`
          : sentMsgId,
      text: cleanText || (cleanMediaUrl ? '📷 Imagen enviada' : ''),
      timestampMillis: nowMs,
      fromMe: true,
      source: params.sourceOverride || 'instagram',
      ...(cleanMediaUrl ? { mediaUrl: cleanMediaUrl, mediaType: 'image' } : {}),
    }

    const nextHistory = [
      ...prevHistory.filter((h) => h?.id !== sentMsgId && h?.id !== outgoingEntry.id),
      outgoingEntry,
    ].slice(-MAX_CHAT_HISTORY)

    await docRef.set(
      {
        id: resolvedDocId,
        channel: 'instagram',
        sourcePackage: 'instagram',
        instagramSenderId: cleanRecipientId,
        chatHistory: nextHistory,
        lastMessage: outgoingEntry.text,
        timestampMillis: nowMs,
        unreadCount: 0,
        canReplyDirectly: true,
        ...(params.sourceOverride === 'ai_agent' ? { aiLastRepliedAtMillis: nowMs } : {}),
        ...(isHumanInstagramReply && manualPauseMinutes > 0 && !keepIndefiniteAdminPause
          ? {
              aiPaused: true,
              aiPausedUntilMillis: nowMs + manualPauseMinutes * 60_000,
              aiPausedAtMillis: nowMs,
              aiPausedBy: 'human_reply',
            }
          : {}),
      },
      { merge: true }
    )

    return { ok: true, messageId: sentMsgId }
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Error al enviar mensaje de Instagram' }
  }
}

async function processAutoRepliesForInstagramMessage(
  businessId: string,
  docRef: FirebaseFirestore.DocumentReference,
  docId: string,
  senderId: string,
  existingDocData: Record<string, any>
): Promise<boolean> {
  const db = ensureAdminDb()
  if (!db) return false

  const rulesSnap = await db
    .collection('businesses')
    .doc(businessId)
    .collection('whatsappAutoReplies')
    .where('enabled', '==', true)
    .get()

  if (rulesSnap.empty) return false

  const rules = rulesSnap.docs
    .map((d): Record<string, any> => ({ id: d.id, ...(d.data() as Record<string, any>) }))
    .filter((r) => String(r.message || '').trim().length > 0)
    .sort((a, b) => Number(a.order ?? a.createdAtMillis ?? 0) - Number(b.order ?? b.createdAtMillis ?? 0))

  if (rules.length === 0) return false

  const needsStoreStatus = rules.some(
    (r) => r.triggerMode === 'store_open' || r.triggerMode === 'store_closed'
  )
  let storeIsOpenCached: boolean | null = null
  if (needsStoreStatus) {
    try {
      const bizSnap = await db.collection('businesses').doc(businessId).get()
      if (bizSnap.exists) {
        storeIsOpenCached = isStoreOpen({ id: bizSnap.id, ...(bizSnap.data() as any) })
      }
    } catch {
      // Ignorar
    }
  }

  const now = new Date()
  const nowMs = now.getTime()
  const persistedLastSent: Record<string, number> =
    existingDocData?.autoReplyLastSent && typeof existingDocData.autoReplyLastSent === 'object'
      ? existingDocData.autoReplyLastSent
      : {}

  const sentUpdates: Record<string, number> = {}

  for (const rule of rules) {
    const mode = String(rule.triggerMode || 'always')
    if (mode === 'order_delivered') continue
    let matchesCondition = false
    if (mode === 'always') matchesCondition = true
    else if (mode === 'store_open') matchesCondition = storeIsOpenCached === true
    else if (mode === 'store_closed') matchesCondition = storeIsOpenCached === false
    else if (mode === 'schedule') {
      matchesCondition = isWithinAutoReplySchedule(
        Array.isArray(rule.daysOfWeek) ? rule.daysOfWeek : [0, 1, 2, 3, 4, 5, 6],
        String(rule.startTime || '00:00'),
        String(rule.endTime || '23:59'),
        now
      )
    }
    if (!matchesCondition) continue

    const cooldownHours = Math.max(0, Number(rule.cooldownHours ?? 12))
    const cooldownMs = cooldownHours * 60 * 60 * 1000
    const lastSentMs = Number(persistedLastSent[rule.id] || 0)
    if (cooldownMs > 0 && nowMs - lastSentMs < cooldownMs) continue

    const res = await sendInstagramDirectMessage({
      businessId,
      docId,
      recipientId: senderId,
      text: String(rule.message).trim(),
      sourceOverride: 'auto_reply',
    })

    if (res.ok) {
      sentUpdates[`autoReplyLastSent.${rule.id}`] = nowMs
    }
  }

  if (Object.keys(sentUpdates).length > 0) {
    await docRef.update(sentUpdates).catch(() => {})
    return true
  }
  return false
}

export async function processIncomingInstagramWebhook(
  body: any,
  options?: { scheduleBackgroundWork?: (task: Promise<unknown>) => void }
): Promise<{ processed: number }> {
  if (!body || body.object !== 'instagram' || !Array.isArray(body.entry)) {
    return { processed: 0 }
  }

  const db = ensureAdminDb()
  if (!db) return { processed: 0 }

  let processed = 0

  for (const entry of body.entry) {
    const igAccountId = String(entry?.id || '').trim()
    if (!igAccountId) continue

    const indexSnap = await db.collection('instagramAccountsIndex').doc(igAccountId).get()
    if (!indexSnap.exists) {
      console.warn(`[Instagram Webhook] igAccountId=${igAccountId} no encontrado en instagramAccountsIndex`)
      continue
    }
    const businessId = String(indexSnap.data()?.businessId || '').trim()
    if (!businessId) continue

    const connSnap = await db
      .collection('businesses')
      .doc(businessId)
      .collection('instagramConnection')
      .doc('status')
      .get()
    const accessToken = String(connSnap.data()?.accessToken || '').trim()

    // Soportar tanto entry.messaging[] como entry.changes[] (field === 'messages')
    const messagingFromChanges = Array.isArray(entry.changes)
      ? entry.changes
          .filter((c: any) => c?.field === 'messages' && c?.value)
          .map((c: any) => c.value)
      : []
    const messagingList = [
      ...(Array.isArray(entry.messaging) ? entry.messaging : []),
      ...messagingFromChanges,
    ]
    for (const event of messagingList) {
      const msg = event?.message
      if (!msg) continue
      const isEcho = Boolean(msg.is_echo)
      const senderId = String(event?.sender?.id || '').trim()
      const recipientId = String(event?.recipient?.id || '').trim()
      const customerIgId = isEcho ? recipientId : senderId
      if (!customerIgId || customerIgId === igAccountId) continue

      const msgId = String(msg.mid || `ig_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`)
      const msgMillis = Number(event?.timestamp || Date.now())
      const nowMillis = Date.now()

      const attachments = Array.isArray(msg.attachments) ? msg.attachments : []
      const firstAttachment = attachments[0]
      const mediaUrl = firstAttachment?.payload?.url || ''
      const isStickerAttachment =
        firstAttachment?.type === 'sticker' || Boolean(firstAttachment?.payload?.sticker_id)
      const mediaType = isStickerAttachment
        ? 'sticker'
        : firstAttachment?.type === 'image'
        ? 'image'
        : firstAttachment?.type === 'audio'
        ? 'audio'
        : firstAttachment?.type === 'video'
        ? 'video'
        : undefined

      const rawText = String(msg.text || '').trim()
      const text =
        rawText ||
        (mediaType === 'sticker'
          ? '💟 Sticker'
          : mediaType === 'image'
          ? '📷 Imagen'
          : mediaType === 'audio'
          ? '🎵 Audio'
          : mediaType === 'video'
          ? '🎬 Video'
          : attachments.length > 0
          ? '📎 Adjunto de Instagram'
          : '')

      if (!text && !mediaUrl) continue

      const docId = `ig:${customerIgId}`
      const docRef = db
        .collection('businesses')
        .doc(businessId)
        .collection('whatsappPending')
        .doc(docId)

      const existingSnap = await docRef.get().catch(() => null)
      const existing = existingSnap?.exists ? existingSnap.data() || {} : {}

      // Resolver perfil (nombre / @username / foto) si aún no está guardado o requiere actualización
      let igUsername = String(existing.instagramUsername || '').trim()
      let displayName = String(existing.displayName || '').trim()
      const existingPicUrl =
        typeof existing.profilePictureUrl === 'string' && existing.profilePictureUrl.trim()
          ? existing.profilePictureUrl.trim()
          : ''
      const lastPicUpdateMs = Number(existing.profilePictureUpdatedAtMillis || 0)
      const picTtlMs = existingPicUrl ? PROFILE_PIC_REFRESH_MS : PROFILE_PIC_RETRY_EMPTY_MS
      const needsProfilePicCheck = Date.now() - lastPicUpdateMs >= picTtlMs

      let fetchedProfilePicUrl: string | undefined
      if ((!igUsername || needsProfilePicCheck) && accessToken) {
        const profile = await fetchInstagramUserProfile(customerIgId, accessToken)
        if (profile?.username) igUsername = profile.username
        if (profile?.name) displayName = profile.name
        if (profile?.profilePic) fetchedProfilePicUrl = profile.profilePic
      }
      const effectiveName =
        displayName || (igUsername ? `@${igUsername}` : `Instagram ${customerIgId.slice(-4)}`)

      const prevHistory: any[] = Array.isArray(existing.chatHistory) ? existing.chatHistory : []
      if (
        prevHistory.some(
          (h) => h?.id === msgId || h?.id === `ai_${msgId}` || h?.id === `auto_${msgId}`
        )
      ) {
        continue // Evitar duplicados por reintentos del webhook de Meta o ecos de Iris/auto-reply
      }

      const isRecentHumanEcho = isEcho && Math.abs(nowMillis - msgMillis) < 15 * 60 * 1000
      const echoAiCfg = isRecentHumanEcho
        ? await getAiAgentConfig(businessId).catch(() => null)
        : null
      const echoPauseMinutes = Number(echoAiCfg?.pauseOnHumanReplyMinutes || 0)
      const keepIndefiniteAdminPause =
        existing?.aiPaused === true &&
        !Number(existing?.aiPausedUntilMillis || 0) &&
        existing?.aiPausedBy === 'whatsapp_admin_bot'

      const isStoryReply = Boolean(msg.reply_to?.story) || firstAttachment?.type === 'story_mention'
      const replyMid = String(msg.reply_to?.mid || '').trim()
      const quotedFromHistory = replyMid
        ? prevHistory.find((h) => h?.id === replyMid)
        : null
      const quotedText = quotedFromHistory?.text
        ? String(quotedFromHistory.text).trim().slice(0, 300)
        : undefined

      const newEntry = {
        id: msgId,
        text,
        timestampMillis: Math.max(nowMillis, msgMillis),
        fromMe: isEcho,
        source: 'instagram',
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(mediaType ? { mediaType } : {}),
        ...(quotedText ? { quotedText } : {}),
        ...(isStoryReply ? { isStoryReply: true } : {}),
      }

      const nextHistory = [...prevHistory, newEntry].slice(-MAX_CHAT_HISTORY)
      const prevRecent: string[] = Array.isArray(existing.recentMessages)
        ? existing.recentMessages
        : []
      const nextRecent = isEcho ? prevRecent : [...prevRecent, text].slice(-MAX_RECENT_MESSAGES)
      const prevUnread = typeof existing.unreadCount === 'number' ? existing.unreadCount : 0

      await docRef.set(
        {
          id: docId,
          channel: 'instagram',
          sourcePackage: 'instagram',
          instagramSenderId: customerIgId,
          instagramUsername: igUsername || null,
          phone: igUsername ? `@${igUsername}` : '',
          rawPhone: '',
          displayName: effectiveName,
          effectiveName,
          lastMessage: text,
          recentMessages: nextRecent,
          chatHistory: nextHistory,
          timestampMillis: Math.max(nowMillis, msgMillis),
          unreadCount: isEcho ? 0 : prevUnread + 1,
          canReplyDirectly: true,
          status: 'pending',
          ...(isRecentHumanEcho && echoPauseMinutes > 0 && !keepIndefiniteAdminPause
            ? {
                aiPaused: true,
                aiPausedUntilMillis: nowMillis + echoPauseMinutes * 60_000,
                aiPausedAtMillis: nowMillis,
                aiPausedBy: 'human_reply',
              }
            : {}),
          ...(needsProfilePicCheck && !fetchedProfilePicUrl
            ? { profilePictureUpdatedAtMillis: Date.now() }
            : {}),
        },
        { merge: true }
      )

      if (needsProfilePicCheck && fetchedProfilePicUrl) {
        void (async () => {
          const uploadedUrl = await cacheExternalProfilePictureToStorage({
            businessId,
            docId,
            sourceUrl: fetchedProfilePicUrl!,
          }).catch(() => null)
          await docRef
            .set(
              {
                ...(uploadedUrl ? { profilePictureUrl: uploadedUrl } : {}),
                profilePictureUpdatedAtMillis: Date.now(),
              },
              { merge: true }
            )
            .catch(() => {})
        })()
      }

      processed++

      if (!isEcho) {
        const bgTask = (async () => {
          let receiptValidationNote: string | undefined
          let effectiveIncomingText = text
          let effectiveHistory = nextHistory

          if (mediaType === 'image' && mediaUrl) {
            try {
              const receiptRes = await processChatImageReceiptForBusiness({
                businessId,
                docId,
                imageUrl: mediaUrl,
                channel: 'instagram',
                customerPhone: String(existing.phone || '').trim() || undefined,
                customerClientId: String(existing.fuddiClientId || '').trim() || undefined,
                existingPreorderState: existing?.preorderState || null,
              })
              if (receiptRes?.chatContextNote) {
                receiptValidationNote = receiptRes.chatContextNote
              }
            } catch {
              // Ignorar error de validación de imagen
            }
          } else if (mediaType === 'audio' && mediaUrl) {
            try {
              const transRes = await processChatAudioTranscriptionForBusiness({
                businessId,
                docId,
                audioUrl: mediaUrl,
                messageId: msgId,
              })
              if (transRes?.transcription?.text) {
                effectiveIncomingText = `[Nota de voz transcrita]: ${transRes.transcription.text}`
                effectiveHistory = nextHistory.map((h) =>
                  h?.id === msgId ? { ...h, audioTranscription: transRes.transcription } : h
                )
              }
            } catch {
              // Ignorar error de transcripción de audio
            }
          }

          const sentStatic = await processAutoRepliesForInstagramMessage(
            businessId,
            docRef,
            docId,
            customerIgId,
            existing
          ).catch(() => false)

          // Si ya respondió un mensaje automático fijo (ej. Bienvenida), omitir la IA en este mensaje para ahorrar cuota
          if (sentStatic) return

          const aiConfig = await getAiAgentConfig(businessId).catch(() => null)
          if (!aiConfig?.enabled || aiConfig.mode !== 'auto_reply' || !aiConfig.channels.instagram) {
            return
          }

          const replyDelaySec = Number(aiConfig.replyDelaySeconds || 0)
          if (replyDelaySec > 0) {
            await new Promise((resolve) => setTimeout(resolve, replyDelaySec * 1000))
          }

          // Releer documento fresco tras la espera/procesamiento para respetar pausas, etiquetas o mensajes más recientes
          const freshSnap = await docRef.get().catch(() => null)
          const freshData: Record<string, any> = freshSnap?.exists
            ? freshSnap.data() || {}
            : existing
          const freshHistory: any[] = Array.isArray(freshData.chatHistory)
            ? freshData.chatHistory
            : effectiveHistory
          const lastFreshEntry =
            freshHistory.length > 0 ? freshHistory[freshHistory.length - 1] : null

          // Si llegó otro mensaje posterior (entrante más nuevo o respuesta humana), abortar esta ejecución
          if (lastFreshEntry && (lastFreshEntry.fromMe === true || lastFreshEntry.id !== msgId)) {
            console.log(
              `[Instagram] Agente IA omitido en ${docId}: hay un mensaje posterior (${lastFreshEntry.id || '-'}, fromMe=${Boolean(lastFreshEntry.fromMe)})`
            )
            return
          }

          const postWaitPauseEval = evaluateChatAiPause({
            labels: freshData.labels,
            ignoredLabels: aiConfig.ignoredLabels,
            aiPaused: freshData.aiPaused === true,
            aiPausedUntilMillis: Number(freshData.aiPausedUntilMillis || 0) || null,
          })
          const postWaitHumanPause = findActiveHumanReplyInHistory({
            chatHistory: freshHistory,
            pauseOnHumanReplyMinutes: Number(aiConfig.pauseOnHumanReplyMinutes || 0),
            aiResumedAtMillis: Number(freshData.aiResumedAtMillis || 0) || null,
          })
          if (postWaitPauseEval.isPaused || postWaitHumanPause) {
            console.log(
              `[Instagram] Agente IA omitido en ${docId}: ${
                postWaitPauseEval.pausedByLabel
                  ? `etiqueta ${postWaitPauseEval.matchedPauseLabel}`
                  : postWaitPauseEval.pausedByFlag
                  ? 'aiPaused'
                  : 'paused_by_human'
              }`
            )
            return
          }

          // Recombinar mensajes consecutivos del cliente si llegaron con texto o transcripción
          const historyForAi = freshHistory.map((h) => {
            if (h?.id === msgId) {
              const matchedEff = effectiveHistory.find((eh) => eh?.id === msgId)
              if (matchedEff?.audioTranscription) {
                return { ...h, audioTranscription: matchedEff.audioTranscription }
              }
            }
            return h
          })
          const verifiedIgClientName = String(freshData?.fuddiClientName || '').trim() || undefined
          const aiResult = await evaluateAndGenerateAutoAiReply({
            businessId,
            channel: 'instagram',
            conversationId: docId,
            existingDocData: freshData,
            chatHistory: historyForAi,
            incomingText: effectiveIncomingText,
            customerName: verifiedIgClientName,
            receiptValidationNote,
          }).catch(() => null)

          if (!aiResult?.ok || !aiResult.reply) return

          // Barrera pre-envío: volver a verificar pausa, etiquetas e intervención humana
          const preSendSnap = await docRef.get().catch(() => null)
          if (preSendSnap?.exists) {
            const preSendData = (preSendSnap.data() || {}) as Record<string, any>
            const preSendHistory: any[] = Array.isArray(preSendData.chatHistory)
              ? preSendData.chatHistory
              : []
            const preSendLast =
              preSendHistory.length > 0 ? preSendHistory[preSendHistory.length - 1] : null
            const hasNewerOrOutgoing = Boolean(
              preSendLast && (preSendLast.fromMe === true || preSendLast.id !== msgId)
            )
            const preSendPauseEval = evaluateChatAiPause({
              labels: preSendData.labels,
              ignoredLabels: aiConfig.ignoredLabels,
              aiPaused: preSendData.aiPaused === true,
              aiPausedUntilMillis: Number(preSendData.aiPausedUntilMillis || 0) || null,
            })
            const preSendHumanPause = findActiveHumanReplyInHistory({
              chatHistory: preSendHistory,
              pauseOnHumanReplyMinutes: Number(aiConfig.pauseOnHumanReplyMinutes || 0),
              aiResumedAtMillis: Number(preSendData.aiResumedAtMillis || 0) || null,
            })
            if (hasNewerOrOutgoing || preSendPauseEval.isPaused || preSendHumanPause) {
              const reasonDetail = preSendPauseEval.pausedByLabel
                ? `Chat etiquetado (${preSendPauseEval.matchedPauseLabel}) antes de enviar`
                : preSendPauseEval.pausedByFlag
                ? 'Iris fue pausado manualmente o por intervención humana antes de enviar'
                : preSendHumanPause
                ? 'Hubo una intervención humana reciente antes de enviar'
                : 'Llegó un mensaje más reciente o una respuesta antes de enviar'
              console.log(`[Instagram] Envío IA omitido antes de enviar en ${docId}: ${reasonDetail}`)
              void updateAiAgentLogOutcome({
                businessId,
                logId: aiResult.logId,
                status: 'discarded',
                statusDetail: reasonDetail,
              })
              return
            }
          }

          const settled = await settleAiOrderBeforeSend({
            businessId,
            conversationId: docId,
            channel: 'instagram',
            reply: aiResult.reply,
            preorderState: aiResult.preorderState,
            customerName: aiResult.createdClient?.nombres || verifiedIgClientName,
            customerPhone:
              aiResult.createdClient?.celular ||
              String(freshData?.phone || freshData?.rawPhone || '').trim() ||
              undefined,
            customerClientId:
              aiResult.createdClient?.id ||
              String(freshData?.fuddiClientId || '').trim() ||
              undefined,
          })
          const sanitizedOutgoingReply = sanitizeOutgoingAiReply(settled.reply)
          if (!sanitizedOutgoingReply) {
            console.warn(
              `[Instagram] Envío IA bloqueado en ${docId}: centinela NO_REPLY o respuesta vacía tras limpieza`
            )
            void updateAiAgentLogOutcome({
              businessId,
              logId: aiResult.logId,
              status: 'discarded',
              statusDetail: 'Respuesta bloqueada: centinela NO_REPLY o vacía',
            })
            return
          }
          const sendRes = await sendInstagramDirectMessage({
            businessId,
            docId,
            recipientId: customerIgId,
            text: sanitizedOutgoingReply,
            sourceOverride: 'ai_agent',
          })
          if (sendRes.ok) {
            if (!settled.handedOff && Array.isArray(aiResult.mediaToSend) && aiResult.mediaToSend.length > 0) {
              for (const media of aiResult.mediaToSend) {
                if (!media?.url) continue
                try {
                  await sendInstagramDirectMessage({
                    businessId,
                    docId,
                    recipientId: customerIgId,
                    text: '',
                    mediaUrl: media.url,
                    sourceOverride: 'ai_agent',
                  })
                } catch (mediaErr) {
                  console.warn('[Instagram] No se pudo enviar imagen adjunta de IA:', mediaErr)
                }
              }
            }
            await docRef
              .set(
                {
                  aiLastRepliedAtMillis: Date.now(),
                  aiLastProvider: aiResult.provider || null,
                  ...(aiResult.createdClient
                    ? {
                        fuddiClientId: aiResult.createdClient.id,
                        fuddiClientName: aiResult.createdClient.nombres,
                        displayName: aiResult.createdClient.nombres,
                        effectiveName: aiResult.createdClient.nombres,
                        isRegisteredClient: true,
                        isUnregistered: false,
                      }
                    : {}),
                  ...settled.conversationUpdates,
                },
                { merge: true }
              )
              .catch(() => {})
            const handoffReason = settled.issueReason || settled.orderResult?.reason || 'unknown'
            void updateAiAgentLogOutcome({
              businessId,
              logId: aiResult.logId,
              status: 'sent',
              createdOrderId: settled.createdOrderId,
              ...(settled.handedOff
                ? {
                    statusDetail: `Handoff por bloqueo al crear orden: ${handoffReason}${
                      settled.orderResult?.detail ? ` (${settled.orderResult.detail})` : ''
                    }`,
                  }
                : {}),
            })
          } else {
            void updateAiAgentLogOutcome({
              businessId,
              logId: aiResult.logId,
              status: 'error',
              statusDetail: sendRes.error || 'Error enviando mensaje por Instagram',
            })
          }
        })()
        options?.scheduleBackgroundWork?.(bgTask)
      }
    }
  }

  return { processed }
}

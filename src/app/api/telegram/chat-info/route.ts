import { NextRequest, NextResponse } from 'next/server'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'

interface TelegramAccountInfo {
  chatId: string
  firstName?: string
  lastName?: string
  username?: string
  title?: string
  type?: string
  linkedAt?: string
}

export async function POST(request: NextRequest) {
  try {
    const adminAuth = ensureAdminAuth()
    const adminDb = ensureAdminDb()

    if (!adminAuth || !adminDb) {
      return NextResponse.json(
        { error: 'Firebase Admin no está configurado.' },
        { status: 500 }
      )
    }

    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''

    if (!token) {
      return NextResponse.json({ error: 'No autenticado.' }, { status: 401 })
    }

    let decodedToken: { uid: string; email?: string }
    try {
      decodedToken = await adminAuth.verifyIdToken(token)
    } catch {
      return NextResponse.json({ error: 'Token inválido o expirado.' }, { status: 401 })
    }

    const body = await request.json()
    const businessId = typeof body?.businessId === 'string' ? body.businessId.trim() : ''
    const forceRefresh = body?.refresh === true

    if (!businessId) {
      return NextResponse.json({ error: 'businessId es requerido.' }, { status: 400 })
    }

    const businessRef = adminDb.collection('businesses').doc(businessId)
    const businessSnap = await businessRef.get()

    if (!businessSnap.exists) {
      return NextResponse.json({ error: 'Tienda no encontrada.' }, { status: 404 })
    }

    const businessData = businessSnap.data() || {}

    // Verificar que el usuario tenga acceso a esta tienda
    const userEmail = (decodedToken.email || '').toLowerCase()
    const isOwner =
      businessData.ownerId === decodedToken.uid ||
      (userEmail && String(businessData.email || '').toLowerCase() === userEmail)
    const isAdmin =
      Array.isArray(businessData.administrators) &&
      businessData.administrators.some(
        (admin: any) =>
          admin?.uid === decodedToken.uid ||
          (userEmail && String(admin?.email || '').toLowerCase() === userEmail)
      )

    if (!isOwner && !isAdmin) {
      return NextResponse.json({ error: 'No autorizado para esta tienda.' }, { status: 403 })
    }

    const chatIds = new Set<string>()
    if (Array.isArray(businessData.telegramChatIds)) {
      businessData.telegramChatIds.forEach((id: any) => {
        if (id) chatIds.add(String(id))
      })
    }
    if (businessData.telegramChatId) {
      chatIds.add(String(businessData.telegramChatId))
    }

    const existingAccounts: Record<string, TelegramAccountInfo> =
      businessData.telegramAccounts && typeof businessData.telegramAccounts === 'object'
        ? { ...businessData.telegramAccounts }
        : {}

    const botToken = process.env.STORE_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN

    if (!botToken || chatIds.size === 0) {
      return NextResponse.json({ accounts: existingAccounts })
    }

    const idsToFetch = Array.from(chatIds).filter((id) => {
      if (forceRefresh) return true
      const existing = existingAccounts[id]
      return !existing || (!existing.firstName && !existing.username && !existing.title)
    })

    if (idsToFetch.length === 0) {
      return NextResponse.json({ accounts: existingAccounts })
    }

    let hasUpdates = false
    const updatedAccounts: Record<string, TelegramAccountInfo> = { ...existingAccounts }

    await Promise.all(
      idsToFetch.map(async (chatId) => {
        try {
          const res = await fetch(
            `https://api.telegram.org/bot${botToken}/getChat?chat_id=${encodeURIComponent(chatId)}`,
            { cache: 'no-store' }
          )
          const data = await res.json()
          if (res.ok && data?.ok && data?.result) {
            const chat = data.result
            updatedAccounts[chatId] = {
              chatId,
              firstName: chat.first_name || '',
              lastName: chat.last_name || '',
              username: chat.username || '',
              title: chat.title || '',
              type: chat.type || 'private',
              linkedAt: existingAccounts[chatId]?.linkedAt || new Date().toISOString(),
            }
            hasUpdates = true
          }
        } catch (err) {
          console.warn(`[Telegram Chat Info] No se pudo consultar chat ${chatId}:`, err)
        }
      })
    )

    if (hasUpdates) {
      await businessRef.update({ telegramAccounts: updatedAccounts })
    }

    return NextResponse.json({ accounts: updatedAccounts })
  } catch (error) {
    console.error('Error en /api/telegram/chat-info:', error)
    return NextResponse.json(
      { error: 'Error consultando información de cuentas de Telegram.' },
      { status: 500 }
    )
  }
}

import { NextRequest, NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { ensureAdminAuth, ensureAdminDb } from '@/lib/firebase-admin'
import { addPhoneToGoogleContact, getContactsConnection } from '@/lib/google-contacts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type PhoneHistoryAction = 'add_additional' | 'set_primary' | 'merge_client'

interface PhoneHistoryEntry {
  phone: string
  action: PhoneHistoryAction
  previousPrimaryPhone?: string
  mergedFromClientId?: string
  mergedFromName?: string
  businessId?: string
  businessName?: string
  actorUid?: string
  actorEmail?: string
  note?: string
  changedAt: string
}

function normalizePhone(raw: string): string {
  const cleaned = String(raw || '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u00A0]/g, '')
  let digits = cleaned.replace(/\D/g, '')
  if (digits.startsWith('00593')) {
    digits = digits.slice(5)
  } else if (digits.startsWith('593') && digits.length >= 11) {
    digits = digits.slice(3)
  }
  if (digits.length === 11 && digits.startsWith('009')) {
    digits = digits.slice(1)
  } else if (digits.length === 9 && digits.startsWith('9')) {
    digits = `0${digits}`
  } else if (digits.length > 0 && !digits.startsWith('0') && digits.length === 9) {
    digits = `0${digits}`
  }
  return digits
}

function buildPhoneSearchVariants(rawPhone: string): string[] {
  const clean = String(rawPhone || '').replace(/[\s\-\(\)]/g, '')
  const normalized = normalizePhone(rawPhone)
  const variants = new Set<string>()
  if (normalized) variants.add(normalized)
  if (clean) variants.add(clean)
  if (normalized.startsWith('0') && normalized.length === 10) {
    const rest = normalized.slice(1)
    variants.add(`+593${rest}`)
    variants.add(`593${rest}`)
    variants.add(rest)
    variants.add(`${normalized.slice(0, 3)} ${normalized.slice(3, 6)} ${normalized.slice(6)}`)
  } else if (normalized.startsWith('9') && normalized.length === 9) {
    variants.add(`0${normalized}`)
    variants.add(`+593${normalized}`)
    variants.add(`593${normalized}`)
  }
  return Array.from(variants).filter(Boolean).slice(0, 10)
}

function sanitizePhoneList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const unique = new Set<string>()
  for (const item of raw) {
    const norm = normalizePhone(String(item || ''))
    if (norm.length >= 9) unique.add(norm)
  }
  return Array.from(unique)
}

function isUserMemberOfBusiness(
  biz: Record<string, any>,
  uid: string,
  email: string,
  tokenBusinessId: string,
  businessId: string
): boolean {
  const ownerId = String(biz.ownerId || '')
  const bizEmail = String(biz.email || '').trim().toLowerCase()
  const adminEmails: string[] = Array.isArray(biz.adminEmails)
    ? biz.adminEmails.map((e: any) => String(e || '').trim().toLowerCase())
    : []
  const administrators: any[] = Array.isArray(biz.administrators) ? biz.administrators : []

  return Boolean(
    (uid && ownerId && uid === ownerId) ||
      (tokenBusinessId && businessId && tokenBusinessId === businessId) ||
      (email && bizEmail && email === bizEmail) ||
      (email && adminEmails.includes(email)) ||
      administrators.some(
        (a) =>
          (uid && a?.uid && String(a.uid) === uid) ||
          (email && a?.email && String(a.email).trim().toLowerCase() === email)
      )
  )
}

async function verifyStoreOrAdminAccess(
  req: NextRequest,
  businessId: string
): Promise<
  | { ok: true; uid: string; email: string; businessName: string }
  | { ok: false; response: NextResponse }
> {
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

  if (businessId === 'fuddi_admin') {
    const adminHeader = (req.headers.get('x-fuddi-admin') || '').trim()
    if (adminHeader === 'authenticated') {
      return { ok: true, uid: 'fuddi-admin', email: '', businessName: 'Fuddi Admin' }
    }
    if (token) {
      try {
        const decoded = await adminAuth.verifyIdToken(token)
        return {
          ok: true,
          uid: String(decoded?.uid || 'fuddi-admin'),
          email: String(decoded?.email || '').trim().toLowerCase(),
          businessName: 'Fuddi Admin',
        }
      } catch {
        // continuar al error 401
      }
    }
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Se requiere sesión de Administrador (/admin) para vincular números' },
        { status: 401 }
      ),
    }
  }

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

  // Verificar primero si es miembro del buzón global de Fuddi Admin
  const isGlobalInboxAdmin = await (async () => {
    if (!email) return false
    try {
      const adminBizSnap = await adminDb.collection('businesses').doc('fuddi_admin').get()
      if (!adminBizSnap.exists) return false
      const emails: string[] = Array.isArray(adminBizSnap.data()?.inboxAdminEmails)
        ? adminBizSnap.data()!.inboxAdminEmails.map((e: any) => String(e || '').trim().toLowerCase())
        : []
      return emails.includes(email)
    } catch {
      return false
    }
  })()

  if (businessId) {
    const bizSnap = await adminDb.collection('businesses').doc(businessId).get()
    if (!bizSnap.exists) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'Negocio no encontrado' }, { status: 404 }),
      }
    }
    const bizData = (bizSnap.data() || {}) as Record<string, any>
    if (isGlobalInboxAdmin || isUserMemberOfBusiness(bizData, uid, email, tokenBusinessId, businessId)) {
      return {
        ok: true,
        uid,
        email,
        businessName: String(bizData.name || '').trim(),
      }
    }
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'No tienes permiso para actualizar clientes desde esta tienda' },
        { status: 403 }
      ),
    }
  }

  // Sin businessId explícito: exigir que el usuario pertenezca al menos a una tienda o sea admin global
  if (isGlobalInboxAdmin) {
    return { ok: true, uid, email, businessName: 'Fuddi Admin' }
  }

  if (tokenBusinessId) {
    const bizSnap = await adminDb.collection('businesses').doc(tokenBusinessId).get().catch(() => null)
    const bizName = bizSnap?.exists ? String(bizSnap.data()?.name || '').trim() : ''
    return { ok: true, uid, email, businessName: bizName }
  }

  const byOwnerSnap = uid
    ? await adminDb.collection('businesses').where('ownerId', '==', uid).limit(1).get().catch(() => null)
    : null
  if (byOwnerSnap && !byOwnerSnap.empty) {
    return { ok: true, uid, email, businessName: String(byOwnerSnap.docs[0].data()?.name || '').trim() }
  }

  if (email) {
    const [byEmailSnap, byAdminEmailsSnap] = await Promise.all([
      adminDb.collection('businesses').where('email', '==', email).limit(1).get().catch(() => null),
      adminDb.collection('businesses').where('adminEmails', 'array-contains', email).limit(1).get().catch(() => null),
    ])
    if (byEmailSnap && !byEmailSnap.empty) {
      return { ok: true, uid, email, businessName: String(byEmailSnap.docs[0].data()?.name || '').trim() }
    }
    if (byAdminEmailsSnap && !byAdminEmailsSnap.empty) {
      return { ok: true, uid, email, businessName: String(byAdminEmailsSnap.docs[0].data()?.name || '').trim() }
    }
  }

  return {
    ok: false,
    response: NextResponse.json(
      { error: 'Se requiere pertenecer a una tienda para vincular números de clientes' },
      { status: 403 }
    ),
  }
}

async function commitBatchedOperations(
  db: FirebaseFirestore.Firestore,
  operations: Array<(batch: FirebaseFirestore.WriteBatch) => void>
) {
  const CHUNK_SIZE = 400
  for (let i = 0; i < operations.length; i += CHUNK_SIZE) {
    const batch = db.batch()
    const chunk = operations.slice(i, i + CHUNK_SIZE)
    chunk.forEach((apply) => apply(batch))
    await batch.commit()
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const targetClientId = String(body?.targetClientId || '').trim()
    const rawNewPhone = String(body?.newPhone || '').trim()
    const makePrimary = Boolean(body?.makePrimary)
    const businessId = String(body?.businessId || '').trim()
    const conversationDocId = String(body?.conversationDocId || '').trim()
    const activeOrderId = String(body?.activeOrderId || '').trim()
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 300) : ''

    if (!targetClientId) {
      return NextResponse.json({ error: 'targetClientId es requerido' }, { status: 400 })
    }

    const normalizedNewPhone = normalizePhone(rawNewPhone)
    if (normalizedNewPhone.length < 9) {
      return NextResponse.json(
        { error: 'El número de teléfono nuevo no es válido (mínimo 9 dígitos).' },
        { status: 400 }
      )
    }

    const authCheck = await verifyStoreOrAdminAccess(req, businessId)
    if (!authCheck.ok) return authCheck.response

    const adminDb = ensureAdminDb()
    if (!adminDb) {
      return NextResponse.json({ error: 'Base de datos no disponible' }, { status: 500 })
    }

    const targetRef = adminDb.collection('clients').doc(targetClientId)
    const targetSnap = await targetRef.get()
    if (!targetSnap.exists) {
      return NextResponse.json({ error: 'No se encontró el cliente seleccionado.' }, { status: 404 })
    }

    const targetData = (targetSnap.data() || {}) as Record<string, any>
    const targetPrimaryPhone = normalizePhone(String(targetData.celular || ''))
    const targetName = String(targetData.nombres || '').trim() || 'Cliente'
    const existingAdditionalPhones = sanitizePhoneList(targetData.additionalPhones).filter(
      (p) => p !== targetPrimaryPhone
    )
    const existingHistory: PhoneHistoryEntry[] = Array.isArray(targetData.phoneHistory)
      ? targetData.phoneHistory.filter((h: any) => h && typeof h === 'object')
      : []

    // Detectar posibles registros duplicados que ya tengan el número nuevo
    const phoneVariants = buildPhoneSearchVariants(normalizedNewPhone)
    const duplicateDocsMap = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>()

    if (phoneVariants.length > 0) {
      const [byPrimarySnap, byAdditionalSnap] = await Promise.all([
        adminDb.collection('clients').where('celular', 'in', phoneVariants).get(),
        adminDb.collection('clients').where('additionalPhones', 'array-contains-any', phoneVariants).get(),
      ])

      for (const docSnap of [...byPrimarySnap.docs, ...byAdditionalSnap.docs]) {
        if (docSnap.id !== targetClientId && !duplicateDocsMap.has(docSnap.id)) {
          duplicateDocsMap.set(docSnap.id, docSnap)
        }
      }
    }

    const duplicateDocs = Array.from(duplicateDocsMap.values())
    const absorbedPhones = new Set<string>()
    const absorbedHistory: PhoneHistoryEntry[] = []
    let nextEmail = String(targetData.email || '').trim()
    let nextNotes = String(targetData.notas || '').trim()
    const batchOps: Array<(batch: FirebaseFirestore.WriteBatch) => void> = []

    const nowIso = new Date().toISOString()
    let firstMergedDuplicateId: string | null = null
    let firstMergedDuplicateName = ''

    for (const dupDoc of duplicateDocs) {
      const dupId = dupDoc.id
      const dupData = (dupDoc.data() || {}) as Record<string, any>
      const dupName = String(dupData.nombres || '').trim()
      if (!firstMergedDuplicateId) {
        firstMergedDuplicateId = dupId
        firstMergedDuplicateName = dupName
      }

      const dupPrimary = normalizePhone(String(dupData.celular || ''))
      if (dupPrimary.length >= 9) absorbedPhones.add(dupPrimary)
      sanitizePhoneList(dupData.additionalPhones).forEach((p) => absorbedPhones.add(p))

      if (!nextEmail && typeof dupData.email === 'string' && dupData.email.trim()) {
        nextEmail = dupData.email.trim()
      }
      if (typeof dupData.notas === 'string' && dupData.notas.trim()) {
        const dupNote = dupData.notas.trim()
        if (!nextNotes) {
          nextNotes = dupNote
        } else if (!nextNotes.includes(dupNote)) {
          nextNotes = `${nextNotes}\n[Fusionado]: ${dupNote}`
        }
      }

      if (Array.isArray(dupData.phoneHistory)) {
        dupData.phoneHistory.forEach((h: any) => {
          if (h && typeof h === 'object') absorbedHistory.push(h)
        })
      }

      // Buscar todos los documentos vinculados al duplicado para re-apuntarlos al cliente objetivo
      const [locsSnap, ordersSnap, creditsSnap, qrSnap, pendingSnap] = await Promise.all([
        adminDb.collection('ubicaciones').where('id_cliente', '==', dupId).get(),
        adminDb.collection('orders').where('customer.id', '==', dupId).get(),
        adminDb.collection('userCredits').where('userId', '==', dupId).get(),
        adminDb.collection('userQRProgress').where('userId', '==', dupId).get(),
        businessId
          ? adminDb
              .collection('businesses')
              .doc(businessId)
              .collection('whatsappPending')
              .where('fuddiClientId', '==', dupId)
              .get()
          : Promise.resolve(null),
      ])

      locsSnap.docs.forEach((d) => {
        batchOps.push((batch) =>
          batch.update(d.ref, {
            id_cliente: targetClientId,
            updatedAt: FieldValue.serverTimestamp(),
          })
        )
      })

      ordersSnap.docs.forEach((d) => {
        batchOps.push((batch) =>
          batch.update(d.ref, {
            'customer.id': targetClientId,
            'customer.name': targetName,
            updatedAt: FieldValue.serverTimestamp(),
          })
        )
      })

      creditsSnap.docs.forEach((d) => {
        batchOps.push((batch) =>
          batch.update(d.ref, {
            userId: targetClientId,
            updatedAt: FieldValue.serverTimestamp(),
          })
        )
      })

      qrSnap.docs.forEach((d) => {
        batchOps.push((batch) =>
          batch.update(d.ref, {
            userId: targetClientId,
            updatedAt: FieldValue.serverTimestamp(),
          })
        )
      })

      if (pendingSnap) {
        pendingSnap.docs.forEach((d) => {
          batchOps.push((batch) =>
            batch.set(
              d.ref,
              {
                fuddiClientId: targetClientId,
                fuddiClientName: targetName,
                fuddiClientEmail: nextEmail,
                fuddiClientNotes: nextNotes,
                effectiveName: targetName,
                displayName: targetName,
                isRegisteredClient: true,
              },
              { merge: true }
            )
          )
        })
      }

      batchOps.push((batch) => batch.delete(dupDoc.ref))
    }

    // Calcular nuevo teléfono principal y lista de adicionales
    const hasMerged = duplicateDocs.length > 0
    let nextPrimary = targetPrimaryPhone || normalizedNewPhone
    let nextAdditional: string[] = []
    let action: PhoneHistoryAction = hasMerged ? 'merge_client' : 'add_additional'

    if (makePrimary && normalizedNewPhone !== targetPrimaryPhone) {
      nextPrimary = normalizedNewPhone
      nextAdditional = Array.from(
        new Set(
          [
            targetPrimaryPhone,
            ...existingAdditionalPhones,
            ...Array.from(absorbedPhones),
          ].filter((p) => p && p.length >= 9 && p !== nextPrimary)
        )
      )
      if (!hasMerged) action = 'set_primary'
    } else {
      nextPrimary = targetPrimaryPhone || normalizedNewPhone
      nextAdditional = Array.from(
        new Set(
          [
            ...existingAdditionalPhones,
            ...Array.from(absorbedPhones),
            normalizedNewPhone,
          ].filter((p) => p && p.length >= 9 && p !== nextPrimary)
        )
      )
    }

    const newHistoryEntry: PhoneHistoryEntry = {
      phone: normalizedNewPhone,
      action,
      ...(targetPrimaryPhone ? { previousPrimaryPhone: targetPrimaryPhone } : {}),
      ...(firstMergedDuplicateId ? { mergedFromClientId: firstMergedDuplicateId } : {}),
      ...(firstMergedDuplicateName ? { mergedFromName: firstMergedDuplicateName } : {}),
      ...(businessId ? { businessId } : {}),
      ...(authCheck.businessName ? { businessName: authCheck.businessName } : {}),
      ...(authCheck.uid ? { actorUid: authCheck.uid } : {}),
      ...(authCheck.email ? { actorEmail: authCheck.email } : {}),
      ...(note ? { note } : {}),
      changedAt: nowIso,
    }

    const nextHistory = [...existingHistory, ...absorbedHistory, newHistoryEntry]

    const clientUpdatePayload: Record<string, any> = {
      celular: nextPrimary,
      additionalPhones: nextAdditional,
      phoneHistory: nextHistory,
      updatedAt: FieldValue.serverTimestamp(),
    }
    if (nextEmail !== String(targetData.email || '').trim()) {
      clientUpdatePayload.email = nextEmail
    }
    if (nextNotes !== String(targetData.notas || '').trim()) {
      clientUpdatePayload.notas = nextNotes
    }

    batchOps.push((batch) => batch.update(targetRef, clientUpdatePayload))

    // Actualizar la conversación actual de WhatsApp (SIN tocar phone ni rawPhone)
    if (businessId && conversationDocId) {
      const convRef = adminDb
        .collection('businesses')
        .doc(businessId)
        .collection('whatsappPending')
        .doc(conversationDocId)
      batchOps.push((batch) =>
        batch.set(
          convRef,
          {
            fuddiClientId: targetClientId,
            fuddiClientName: targetName,
            fuddiClientEmail: nextEmail,
            fuddiClientNotes: nextNotes,
            effectiveName: targetName,
            displayName: targetName,
            isRegisteredClient: true,
          },
          { merge: true }
        )
      )
    }

    // Actualizar la orden activa/borrador si fue enviada
    if (activeOrderId) {
      const orderRef = adminDb.collection('orders').doc(activeOrderId)
      const orderSnap = await orderRef.get()
      if (orderSnap.exists) {
        const orderData = orderSnap.data() || {}
        const matchesBusiness = !businessId || !orderData.businessId || String(orderData.businessId) === businessId
        if (matchesBusiness) {
          batchOps.push((batch) =>
            batch.update(orderRef, {
              'customer.id': targetClientId,
              'customer.name': targetName,
              'customer.phone': normalizedNewPhone,
              updatedAt: FieldValue.serverTimestamp(),
            })
          )
        }
      }
    }

    await commitBatchedOperations(adminDb, batchOps)

    // Leer ubicaciones actualizadas del cliente objetivo
    const locsResultSnap = await adminDb
      .collection('ubicaciones')
      .where('id_cliente', '==', targetClientId)
      .get()

    const locations = locsResultSnap.docs.map((d) => {
      const ld = d.data() || {}
      return {
        id: d.id,
        id_cliente: String(ld.id_cliente || targetClientId),
        referencia: String(ld.referencia || ''),
        sector: String(ld.sector || ''),
        tarifa: String(ld.tarifa || ''),
        latlong: String(ld.latlong || ''),
        label: ld.label ? String(ld.label) : undefined,
        photo: String(ld.photo || ''),
        isFavorite: Boolean(ld.isFavorite),
        createdBy: ld.createdBy === 'admin' ? 'admin' : ld.createdBy === 'client' ? 'client' : undefined,
      }
    })

    // En segundo plano: intentar agregar el número adicional en Google Contacts si aplica
    void (async () => {
      try {
        const connection = await getContactsConnection()
        if (!connection || connection.status !== 'connected') return
        const resourceName = String(targetData.googleContactResourceName || '').trim()
        if (!resourceName) return
        await addPhoneToGoogleContact({
          resourceName,
          name: targetName,
          phone: normalizedNewPhone,
          allPhones: [nextPrimary, ...nextAdditional],
          email: nextEmail || undefined,
          notes: nextNotes || undefined,
        })
      } catch (gErr) {
        console.warn('[api/clients/link-phone] Error no fatal en Google Contacts:', gErr)
      }
    })()

    return NextResponse.json({
      success: true,
      client: {
        id: targetClientId,
        nombres: targetName,
        celular: nextPrimary,
        additionalPhones: nextAdditional,
        phoneHistory: nextHistory,
        email: nextEmail,
        notas: nextNotes,
        photoURL: String(targetData.photoURL || ''),
        fecha_de_registro: String(targetData.fecha_de_registro || ''),
        pinHash: targetData.pinHash || null,
        telegramChatId: targetData.telegramChatId || undefined,
        sessionVersion: typeof targetData.sessionVersion === 'number' ? targetData.sessionVersion : 0,
      },
      locations,
      linkedPhone: normalizedNewPhone,
      mergedDuplicateClientId: firstMergedDuplicateId,
    })
  } catch (error: any) {
    console.error('[api/clients/link-phone] Error vinculando número:', error)
    return NextResponse.json(
      { error: error?.message || 'Error interno al vincular el número al cliente.' },
      { status: 500 }
    )
  }
}

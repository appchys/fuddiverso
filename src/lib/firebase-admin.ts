import { initializeApp, cert, getApps, App } from 'firebase-admin/app'
import { getAuth, Auth } from 'firebase-admin/auth'
import { getFirestore, Firestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'

const STORAGE_BUCKET_NAME = 'multitienda-69778.firebasestorage.app'

let adminDb: Firestore | null = null
let adminAuth: Auth | null = null

function ensureAdminApp(): App | null {
  let serviceAccount: any = null

  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY)

      if (serviceAccount.private_key && typeof serviceAccount.private_key === 'string' && serviceAccount.private_key.includes('\\n')) {
        serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n')
      }
    } catch (error) {
      console.warn('[Firebase Admin] Error al parsear FIREBASE_SERVICE_ACCOUNT_KEY:', error)
    }
  }

  if (!serviceAccount) {
    try {
      const credentialFiles = [
        'multitienda-69778-firebase-adminsdk-fbsvc-496524456f.json',
        'sa_key.json'
      ]

      for (const fileName of credentialFiles) {
        const credentialsPath = path.join(process.cwd(), fileName)
        if (fs.existsSync(credentialsPath)) {
          serviceAccount = JSON.parse(fs.readFileSync(credentialsPath, 'utf-8'))
          break
        }
      }
    } catch (error) {
      console.warn('[Firebase Admin] No se pudieron leer las credenciales del archivo:', error)
    }
  }

  try {
    const apps = getApps()

    if (apps.length > 0) {
      return apps[0]
    }

    if (serviceAccount && serviceAccount.private_key) {
      return initializeApp({
        credential: cert(serviceAccount)
      })
    }

    console.error('[Firebase Admin] No hay serviceAccount ni apps inicializadas')
    return null
  } catch (error) {
    console.error('[Firebase Admin] Error critico de inicializacion:', error)
    return null
  }
}

export function ensureAdminDb(): Firestore | null {
  if (adminDb) return adminDb

  const app = ensureAdminApp()
  if (!app) return null

  adminDb = getFirestore(app)
  try {
    adminDb.settings({ ignoreUndefinedProperties: true })
  } catch {
    // Ya inicializado previamente
  }
  return adminDb
}

export function ensureAdminAuth(): Auth | null {
  if (adminAuth) return adminAuth

  const app = ensureAdminApp()
  if (!app) return null

  adminAuth = getAuth(app)
  return adminAuth
}

export async function uploadWhatsAppMediaToStorage(params: {
  businessId: string
  fileName: string
  buffer: Buffer
  contentType: string
}): Promise<string | null> {
  try {
    const app = ensureAdminApp()
    if (!app) return null
    const bucket = getStorage(app).bucket(STORAGE_BUCKET_NAME)
    const safeBiz = params.businessId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const safeName = params.fileName.replace(/[^a-zA-Z0-9_.-]/g, '_')
    const objectPath = `whatsapp_media/${safeBiz}/${Date.now()}_${safeName}`
    const token = crypto.randomUUID()
    const file = bucket.file(objectPath)
    await file.save(params.buffer, {
      resumable: false,
      contentType: params.contentType,
      metadata: {
        cacheControl: 'public, max-age=31536000',
        metadata: {
          firebaseStorageDownloadTokens: token,
        },
      },
    })
    return `https://firebasestorage.googleapis.com/v0/b/${STORAGE_BUCKET_NAME}/o/${encodeURIComponent(
      objectPath
    )}?alt=media&token=${token}`
  } catch (err) {
    console.warn('[Firebase Admin Storage] Error subiendo media de WhatsApp:', err)
    return null
  }
}

export async function uploadChatProfilePictureToStorage(params: {
  businessId: string
  docId: string
  buffer: Buffer
  contentType: string
}): Promise<string | null> {
  try {
    const app = ensureAdminApp()
    if (!app) return null
    const bucket = getStorage(app).bucket(STORAGE_BUCKET_NAME)
    const safeBiz = params.businessId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const safeDoc = params.docId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const objectPath = `chat_avatars/${safeBiz}/${safeDoc}`
    const token = crypto.randomUUID()
    const file = bucket.file(objectPath)
    await file.save(params.buffer, {
      resumable: false,
      contentType: params.contentType,
      metadata: {
        cacheControl: 'public, max-age=86400',
        metadata: {
          firebaseStorageDownloadTokens: token,
        },
      },
    })
    return `https://firebasestorage.googleapis.com/v0/b/${STORAGE_BUCKET_NAME}/o/${encodeURIComponent(
      objectPath
    )}?alt=media&token=${token}`
  } catch (err) {
    console.warn('[Firebase Admin Storage] Error subiendo foto de perfil de chat:', err)
    return null
  }
}

export async function uploadRestaurantPreProfileImage(params: {
  profileId: string
  buffer: Buffer
  contentType: string
}): Promise<string | null> {
  try {
    const app = ensureAdminApp()
    if (!app) return null
    const bucket = getStorage(app).bucket(STORAGE_BUCKET_NAME)
    const safeProfileId = params.profileId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const objectPath = `restaurant_preprofiles/${safeProfileId}/image`
    const token = crypto.randomUUID()
    const file = bucket.file(objectPath)
    await file.save(params.buffer, {
      resumable: false,
      contentType: params.contentType,
      metadata: {
        cacheControl: 'public, max-age=31536000',
        metadata: {
          firebaseStorageDownloadTokens: token,
        },
      },
    })
    return `https://firebasestorage.googleapis.com/v0/b/${STORAGE_BUCKET_NAME}/o/${encodeURIComponent(
      objectPath
    )}?alt=media&token=${token}`
  } catch (err) {
    console.warn('[Firebase Admin Storage] Error guardando imagen de pre-perfil:', err)
    return null
  }
}

export async function cacheExternalProfilePictureToStorage(params: {
  businessId: string
  docId: string
  sourceUrl: string
}): Promise<string | null> {
  const cleanUrl = String(params.sourceUrl || '').trim()
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return null

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)

  try {
    const res = await fetch(cleanUrl, {
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FuddiBot/1.0)',
      },
    })
    if (!res.ok) return null

    const rawContentType = String(res.headers.get('content-type') || '').toLowerCase()
    const contentType = rawContentType.split(';')[0].trim() || 'image/jpeg'
    if (!contentType.startsWith('image/')) return null

    const arrayBuffer = await res.arrayBuffer()
    if (!arrayBuffer.byteLength || arrayBuffer.byteLength > 3 * 1024 * 1024) {
      return null
    }

    return await uploadChatProfilePictureToStorage({
      businessId: params.businessId,
      docId: params.docId,
      buffer: Buffer.from(arrayBuffer),
      contentType,
    })
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

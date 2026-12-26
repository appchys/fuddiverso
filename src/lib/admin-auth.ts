import { NextRequest } from 'next/server'
import { ensureAdminAuth } from '@/lib/firebase-admin'

export const DEFAULT_ADMIN_EMAILS = [
  'fuddi.ec@gmail.com',
  'appchys.ec@gmail.com',
  'munchys.ec@gmail.com',
]

export function getAllowedAdminEmails(): string[] {
  const envList = String(process.env.FUDDI_ADMIN_INBOX_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)

  return Array.from(new Set([...DEFAULT_ADMIN_EMAILS, ...envList]))
}

export interface AdminAuthResult {
  ok: true
  email: string
}

export interface AdminAuthError {
  ok: false
  status: number
  error: string
}

export async function verifyAdminRequest(
  req: NextRequest
): Promise<AdminAuthResult | AdminAuthError> {
  const adminAuth = ensureAdminAuth()
  if (!adminAuth) {
    return { ok: false, status: 500, error: 'Firebase Admin no disponible' }
  }

  const authHeader = req.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token) {
    return { ok: false, status: 401, error: 'Inicia sesión con Google para continuar' }
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token)
    const email = String(decoded?.email || '').trim().toLowerCase()
    if (!email) {
      return { ok: false, status: 400, error: 'La cuenta no tiene correo electrónico' }
    }

    const allowList = getAllowedAdminEmails()

    if (!allowList.includes(email)) {
      return {
        ok: false,
        status: 403,
        error: 'Este correo no está autorizado para acceder al Panel Admin',
      }
    }

    return { ok: true, email }
  } catch {
    return { ok: false, status: 401, error: 'Sesión inválida o expirada. Vuelve a iniciar sesión.' }
  }
}

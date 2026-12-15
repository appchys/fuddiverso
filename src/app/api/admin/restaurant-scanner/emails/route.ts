import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminRequest } from '@/lib/admin-auth'

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}/g
const MAILTO_REGEX = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12})/gi

const IGNORED_DOMAINS = [
  'example.com',
  'example.org',
  'sentry.io',
  'sentry-next.wixpress.com',
  'wixpress.com',
  'wix.com',
  'squarespace.com',
  'wordpress.org',
  'w3.org',
  'schema.org',
  'googleapis.com',
  'googleusercontent.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'cloudflare.com',
  'domain.com',
  'email.com',
  'yoursite.com',
  'yourdomain.com',
]

const IGNORED_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.css', '.js', '.ico', '.woff', '.ttf']

function isSafePublicUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^169\.254\./.test(host)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function isValidBusinessEmail(candidate: string): boolean {
  const email = candidate.trim().toLowerCase()
  if (email.length < 6 || email.length > 100) return false
  if (IGNORED_EXTENSIONS.some((ext) => email.endsWith(ext))) return false
  const parts = email.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  if (!local || !domain || !domain.includes('.')) return false
  if (IGNORED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return false
  if (/^(noreply|no-reply|donotreply|mailer-daemon|postmaster)$/i.test(local)) return false
  return true
}

function extractBestEmailFromHtml(html: string): string {
  const found: string[] = []

  // Priorizar enlaces mailto:
  let match: RegExpExecArray | null
  MAILTO_REGEX.lastIndex = 0
  while ((match = MAILTO_REGEX.exec(html)) !== null) {
    const email = match[1]?.trim().toLowerCase()
    if (email && isValidBusinessEmail(email)) {
      return email
    }
  }

  // Buscar correos en el texto/HTML visible
  const plain = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
  const matches = plain.match(EMAIL_REGEX) || []
  for (const raw of matches) {
    const email = raw.trim().toLowerCase()
    if (isValidBusinessEmail(email) && !found.includes(email)) {
      found.push(email)
    }
  }

  if (found.length === 0) return ''

  // Preferir correos de contacto comunes
  const preferred = found.find((e) => /^(info|hola|contacto|contact|reservas|ventas|admin|gerencia)@/i.test(e))
  return preferred || found[0]
}

async function fetchEmailFromWebsite(websiteUri: string): Promise<string> {
  const parsed = isSafePublicUrl(websiteUri)
  if (!parsed) return ''

  // Omitir redes sociales que bloquean scraping HTML directo y no publican email en HTML estático
  const host = parsed.hostname.toLowerCase()
  if (
    host.includes('instagram.com') ||
    host.includes('facebook.com') ||
    host.includes('tiktok.com') ||
    host.includes('wa.me') ||
    host.includes('whatsapp.com') ||
    host.includes('linktr.ee')
  ) {
    return ''
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 3500)

  try {
    const res = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FuddiDirectoryBot/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
    })

    if (!res.ok) return ''
    const contentType = res.headers.get('content-type') || ''
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return ''
    }

    const html = (await res.text()).slice(0, 250000)
    return extractBestEmailFromHtml(html)
  } catch {
    return ''
  } finally {
    clearTimeout(timeout)
  }
}

export async function POST(req: NextRequest) {
  const authResult = await verifyAdminRequest(req)
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.error }, { status: authResult.status })
  }

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Cuerpo JSON inválido' }, { status: 400 })
  }

  const items: Array<{ id: string; websiteUri: string }> = Array.isArray(body?.items)
    ? body.items
        .filter(
          (item: any) =>
            item &&
            typeof item.id === 'string' &&
            typeof item.websiteUri === 'string' &&
            item.websiteUri.trim().length > 0
        )
        .slice(0, 20)
    : []

  const emails: Record<string, string> = {}
  const CONCURRENCY = 5

  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY)
    const results = await Promise.all(
      batch.map(async (item) => {
        const email = await fetchEmailFromWebsite(item.websiteUri)
        return { id: item.id, email }
      })
    )
    for (const r of results) {
      if (r.email) {
        emails[r.id] = r.email
      }
    }
  }

  return NextResponse.json({ ok: true, emails })
}

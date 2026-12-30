export type TopClientPeriod = 'month' | 'all_time'

export interface TopClientEntry {
  rank: 1 | 2 | 3
  displayName: string
  initials: string
  avatarSeed: string
  photoURL: string | null
  ordersCount: number
  storesCount: number
}

export interface TopClientsPayload {
  version?: number
  monthKey: string
  monthLabel: string
  monthly: TopClientEntry[]
  allTime: TopClientEntry[]
  updatedAtMs: number
}

const ECUADOR_OFFSET_MS = -5 * 60 * 60 * 1000

const SPANISH_MONTHS = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
]

const FAKE_PHONES = new Set(['0912345678', '0987654321', '0900000000'])

const EXCLUDED_NAME_REGEX =
  /^(mesa\b|cliente\b|consumidor\s+final|anonimo|anónimo|sin\s+nombre|prueba\b|test\b|barra\b|caja\b|local\b)/i

const NUMERIC_ONLY_NAME_REGEX = /^\+?\d[\d\s\-().]*$/

function capitalizeSpanishWord(word: string): string {
  if (!word) return ''
  return word.charAt(0).toLocaleUpperCase('es-EC') + word.slice(1).toLocaleLowerCase('es-EC')
}

const NON_ALNUM_EDGE_REGEX =
  /^[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜàèìòùÀÈÌÒÙâêîôûÂÊÎÔÛçÇ]+|[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜàèìòùÀÈÌÒÙâêîôûÂÊÎÔÛçÇ]+$/g

export function formatShortClientName(rawName: string): string {
  const withoutParens = String(rawName || '').replace(/\([^)]*\)/g, ' ')
  const tokens = withoutParens
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((part) => part.replace(NON_ALNUM_EDGE_REGEX, ''))
    .filter(Boolean)

  if (tokens.length === 0) return 'Cliente'

  const first = capitalizeSpanishWord(tokens[0])
  if (tokens.length === 1) return first

  const lastNameToken = tokens.length >= 4 ? tokens[2] : tokens[1]
  const initial = lastNameToken.charAt(0).toLocaleUpperCase('es-EC')
  return initial ? `${first} ${initial}.` : first
}

export function isValidRealClientPhone(normalizedPhone: string): boolean {
  const phone = String(normalizedPhone || '').trim()
  if (!/^09\d{8}$/.test(phone)) return false
  if (/^09(\d)\1{7}$/.test(phone)) return false
  if (FAKE_PHONES.has(phone)) return false
  return true
}

export function isExcludedClientName(rawName: string): boolean {
  const cleaned = String(rawName || '').trim().replace(/\s+/g, ' ')
  if (!cleaned) return true
  if (NUMERIC_ONLY_NAME_REGEX.test(cleaned)) return true
  return EXCLUDED_NAME_REGEX.test(cleaned)
}

export function getEcuadorCurrentMonthInfo(now: Date = new Date()): {
  monthKey: string
  monthLabel: string
  monthStartUtcMs: number
} {
  const ec = new Date(now.getTime() + ECUADOR_OFFSET_MS)
  const year = ec.getUTCFullYear()
  const monthIndex = ec.getUTCMonth()
  const monthKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}`
  const monthLabel = SPANISH_MONTHS[monthIndex] || 'Este mes'
  const monthStartUtcMs = Date.UTC(year, monthIndex, 1, 5, 0, 0, 0)
  return { monthKey, monthLabel, monthStartUtcMs }
}

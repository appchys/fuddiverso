const GOOGLE_AVATAR_COLORS = [
  '#1A73E8', // Google Blue
  '#D93025', // Google Red
  '#1E8E3E', // Google Green
  '#E37400', // Google Orange
  '#8E24AA', // Google Purple
  '#00897B', // Google Teal
  '#3949AB', // Google Indigo
  '#C2185B', // Google Pink
]

/**
 * Obtiene hasta 2 iniciales en mayúsculas a partir del nombre del cliente.
 */
export function getClientInitials(name?: string | null): string {
  const cleaned = String(name || '').trim().replace(/\s+/g, ' ')
  if (!cleaned) return 'CL'

  const parts = cleaned.split(' ').filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0].charAt(0)}${parts[1].charAt(0)}`.toUpperCase()
  }

  return cleaned.slice(0, 2).toUpperCase()
}

/**
 * Retorna un color de fondo determinístico inspirado en la paleta de avatares de Google.
 */
export function getGoogleAvatarColor(seed?: string | null): string {
  const key = String(seed || 'cliente').trim().toLowerCase()
  let hash = 0
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash) + key.charCodeAt(i)
    hash |= 0
  }
  return GOOGLE_AVATAR_COLORS[Math.abs(hash) % GOOGLE_AVATAR_COLORS.length]
}

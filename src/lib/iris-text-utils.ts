/**
 * Utilidades de texto puras de Iris (sin dependencias de Firebase) para poder probarlas de forma aislada.
 */

export function isPassiveAckOrClosingMessage(rawText: string): boolean {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return false
  if (trimmed.length > 60) return false

  // Quitar acentos, emojis y signos de puntuación
  const normalized = trimmed
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

  // Solo emojis o signos (ej. "👍", "🙏", "👌")
  if (!normalized) return true
  if (normalized.length > 45 || /\d/.test(normalized)) return false

  const PASSIVE_WORDS = new Set([
    'ok',
    'oki',
    'okis',
    'okay',
    'okey',
    'k',
    'gracias',
    'gracia',
    'muchas',
    'mil',
    'listo',
    'lista',
    'perfecto',
    'perfecta',
    'chevere',
    'genial',
    'dale',
    'ya',
    'bien',
    'esta',
    'de',
    'acuerdo',
    'entendido',
    'excelente',
    'super',
    'bueno',
    'buenisimo',
    'vale',
    'claro',
    'si',
    'sip',
    'sii',
    'aja',
    'amen',
    'bendiciones',
    'hasta',
    'manana',
    'luego',
    'chao',
    'chau',
    'bye',
    'adios',
    'nos',
    'vemos',
    'todo',
    'muy',
    'amable',
    'por',
    'favor',
  ])

  const tokens = normalized.split(' ').filter(Boolean)
  if (tokens.length === 0 || tokens.length > 6) return false
  return tokens.every((t) => PASSIVE_WORDS.has(t))
}

/**
 * Detecta si el texto visible afirma que el pedido YA pasó a cocina / quedó confirmado o registrado.
 * Ignora oraciones interrogativas (p. ej. "¿Lo pasamos a cocina?").
 */
export function replyClaimsOrderPlaced(text: string): boolean {
  const sentences = String(text || '')
    .split(/(?<=[.!?\n])/)
    .map((s) => s.trim())
    .filter(Boolean)
  const negationRe =
    /\b(?:no|nunca|a[uú]n\s+no|todav[ií]a\s+no|sin)\s+(?:se\s+)?(?:ha\s+|hemos\s+)?(?:(?:pas[oó]|pasamos|pasando|pasad[oa]|ingres[oó]|ingresad[oa]|enviamos|envi[eé]|envi[oó]|enviad[oa]|mand[eé]|mand[oó]|mandad[oa]|qued[oó]|est[aá]|encuentra)\s+(?:(?:tu|su|el|la)\s+(?:pedido|orden)\s+)?(?:a|en|para)\s+(?:la\s+)?cocina|(?:est[aá]|qued[oó]|fue)\s+(?:confirmad[oa]|registrad[oa]|agendad[oa])|(?:confirm[eé]|confirm[oó]|confirmamos|registr[eé]|registr[oó]|registramos|agend[eé]|agend[oó]|agendamos|dej[eé]|dejamos)\s+(?:tu|su|el|la)\s+(?:pedido|orden)|(?:confirmad[oa]|registrad[oa]|agendad[oa]))\b/i
  const conditionalOrOfferRe =
    /\b(?:cuando\s+(?:nos\s+|me\s+)?confirmes|cuando\s+est[eé]\s+(?:list[oa]|confirmad[oa])|una\s+vez\s+(?:que\s+)?(?:nos\s+|me\s+)?(?:confirmes|confirmad[oa]|recibamos)|en\s+cuanto\s+(?:nos\s+|me\s+)?confirmes|apenas\s+(?:nos\s+|me\s+)?confirmes|si\s+(?:nos\s+|me\s+)?confirmas|si\s+(?:deseas|quieres|gustas)\s+(?:que\s+(?:lo|la)\s+)?(?:pasemos|enviemos|agendemos|confirmemos|registremos|dejar|agendar|confirmar|registrar)|al\s+confirmar|hasta\s+(?:que\s+)?(?:confirmes|recibir)|puedes?\s+(?:dejar|agendar|confirmar|registrar)|podemos\s+(?:dejar|agendar|confirmar|registrar|pasar|enviar)|para\s+(?:poder\s+)?(?:dejar|agendar|confirmar|registrar|pasar|enviar))\b/i
  const claimRe = new RegExp(
    [
      String.raw`\b(?:(?:ha|hemos)\s+(?:pasado|enviado|mandado|ingresado)|pas[oó]|pasamos|pasando|ingres[oó]|enviamos|envi[eé]|envi[oó]|mand[eé]|mand[oó]|qued[oó]|est[aá]|encuentra)\s+(?:(?:tu|su|el|la)\s+(?:pedido|orden)\s+)?(?:ya\s+)?(?:a|en|para)\s+(?:la\s+)?cocina\b`,
      String.raw`\b(?:pedido|orden)\s+(?:ya\s+)?(?:est[aá]|qued[oó]|fue)\s+(?:ya\s+)?(?:confirmad[oa]|registrad[oa]|agendad[oa])\b`,
      String.raw`\b(?:ya\s+)?(?:est[aá]|qued[oó]|fue)\s+(?:confirmad[oa]|registrad[oa]|agendad[oa])\s+(?:tu|su|el|la)\s+(?:pedido|orden)\b`,
      String.raw`\b(?:pedido|orden)\s+(?:ya\s+)?(?:confirmad[oa]|registrad[oa]|agendad[oa])\b`,
      String.raw`\b(?:pedido|orden)\s+(?:ya\s+)?se\s+(?:confirm[oó]|registr[oó]|agend[oó])(?![a-záéíóúüñ0-9_])`,
      String.raw`\b(?:ya\s+)?se\s+(?:confirm[oó]|registr[oó]|agend[oó])\s+(?:tu|su|el|la)\s+(?:pedido|orden)\b`,
      String.raw`\bya\s+(?:confirm[eé]|confirmamos|registr[eé]|registramos|agend[eé]|agendamos|dej[eé]|dejamos)\s+(?:tu|su|el|la)\s+(?:pedido|orden)\b`,
      String.raw`\b(?:te\s+(?:lo|la)|lo|la)\s+(?:enviamos|mandamos|despachamos|preparamos)\s+(?:de\s+inmediato|enseguida|en\s+seguida|ahora\s+mismo|ya\s+mismo)\b`,
      String.raw`\b(?:ya\s+)?(?:estamos\s+preparando|empezamos\s+a\s+preparar|comenzamos\s+a\s+preparar)\s+(?:tu|su|el|la)\s+(?:pedido|orden)\b`,
    ].join('|'),
    'i'
  )
  return sentences.some(
    (s) =>
      !s.startsWith('¿') &&
      !s.endsWith('?') &&
      !negationRe.test(s) &&
      !conditionalOrOfferRe.test(s) &&
      claimRe.test(s)
  )
}

/**
 * Detecta si el razonamiento interno (`reasoning`) del modelo indica explícitamente que marcó
 * el pedido como confirmado / lo pasó a cocina (útil para disparar el reintento correctivo
 * cuando el modelo olvida incluir el bloque `preorder` completo).
 */
export function reasoningClaimsOrderConfirmed(reasoning?: string | null): boolean {
  const text = String(reasoning || '').trim()
  if (!text) return false
  const negOrPendingRe =
    /\b(?:a[uú]n\s+no|todav[ií]a\s+no|no\s+confirm[oó]|sin\s+confirmar|falta\s+(?:confirmar|conocer|saber|el\s+m[eé]todo|la\s+direcci[oó]n|ubicaci[oó]n)|pedir\s+(?:la\s+)?confirmaci[oó]n|solicitar\s+(?:la\s+)?confirmaci[oó]n|antes\s+de\s+(?:pasar|enviar|confirmar)|customerConfirmed\s*(?:como\s+|:\s*|es\s+|=\s*)?false)\b/i
  if (negOrPendingRe.test(text)) return false

  const confirmedReasoningRe = new RegExp(
    [
      String.raw`\b(?:marc(?:o|amos|a|ando)|se\s+marca|pongo|ponemos)\s+(?:el\s+pedido\s+como\s+confirmado|la\s+orden\s+como\s+confirmada|customerConfirmed\s*(?:como\s+|:\s*|en\s+|=\s*)?true)\b`,
      String.raw`\b(?:se\s+pasa|pasamos|paso|enviamos|env[ií]o)\s+(?:el\s+pedido|la\s+orden)\s+a\s+(?:la\s+)?cocina\b`,
      String.raw`\b(?:confirm(?:o|amos)\s+el\s+pedido\s+y\s+(?:lo\s+)?(?:pasamos|enviamos)|pedido\s+(?:queda|qued[oó])\s+confirmado)\b`,
    ].join('|'),
    'i'
  )
  return confirmedReasoningRe.test(text)
}

const NO_REPLY_TAG_REGEX_G =
  /<\s*\/?\s*NO[\s_-]*REPLY\s*\/?\s*>|\[\s*NO[\s_-]*REPLY\s*\]/gi

export function isNoReplySentinel(rawText?: string | null): boolean {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return false
  const unwrapped = trimmed.replace(/^[`"'*_\s]+|[`"'*_\s.]+$/g, '')
  if (!unwrapped) return false
  if (/^NO[\s_-]*REPLY$/i.test(unwrapped)) return true
  const stripped = unwrapped.replace(NO_REPLY_TAG_REGEX_G, '')
  return stripped !== unwrapped && stripped.replace(/[`"'*_\s.]+/g, '') === ''
}

export function stripNoReplyTokens(rawText: string): string {
  return rawText.replace(NO_REPLY_TAG_REGEX_G, '').trim()
}

/**
 * Detecta si un texto saliente parece un objeto JSON interno de Iris filtrado por error
 * (completo o truncado) y, de ser así, intenta rescatar su campo `"message"`.
 */
function unwrapLeakedIrisJsonEnvelope(text: string): { isLeakedJson: boolean; recoveredMessage: string | null } {
  const unwrapped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  if (!unwrapped.startsWith('{')) {
    return { isLeakedJson: false, recoveredMessage: null }
  }
  if (!/"(?:action|message|preorder|reasoning|clientNote|locationLabels)"\s*:/i.test(unwrapped)) {
    return { isLeakedJson: false, recoveredMessage: null }
  }

  try {
    const parsed = JSON.parse(unwrapped)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (String(parsed.action || '').trim().toLowerCase() === 'silent') {
        return { isLeakedJson: true, recoveredMessage: null }
      }
      const msg = typeof parsed.message === 'string' ? parsed.message.trim() : ''
      return { isLeakedJson: true, recoveredMessage: msg || null }
    }
  } catch {
    // JSON truncado: extraer manualmente el string de "message"
    const keyMatch = /"message"\s*:\s*"/i.exec(unwrapped)
    if (keyMatch) {
      let i = keyMatch.index + keyMatch[0].length
      let rawVal = ''
      let escaped = false
      while (i < unwrapped.length) {
        const ch = unwrapped[i]
        if (escaped) {
          rawVal += ch
          escaped = false
          i++
          continue
        }
        if (ch === '\\') {
          rawVal += ch
          escaped = true
          i++
          continue
        }
        if (ch === '"') break
        rawVal += ch
        i++
      }
      const safeRaw = escaped ? rawVal.slice(0, -1) : rawVal
      if (safeRaw.trim()) {
        try {
          const decoded = JSON.parse(`"${safeRaw}"`).trim()
          if (decoded) return { isLeakedJson: true, recoveredMessage: decoded }
        } catch {
          const fallback = safeRaw
            .replace(/\\n/g, '\n')
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\')
            .trim()
          if (fallback) return { isLeakedJson: true, recoveredMessage: fallback }
        }
      }
    }
  }

  return { isLeakedJson: true, recoveredMessage: null }
}

/**
 * Elimina redundancias frecuentes de "hoy" en avisos de cierre generados por el modelo
 * (ej. "Hoy ya cerramos por hoy" -> "Ya cerramos por hoy",
 * "Hola, hoy ya cerramos por hoy" -> "Hola, ya cerramos por hoy").
 */
export function cleanRedundantHoyPhrasing(text: string): string {
  if (!text) return text

  const matchCase = (originalPrefix: string, replacement: string): string => {
    const firstChar = originalPrefix.trim().charAt(0)
    if (firstChar && firstChar === firstChar.toUpperCase() && firstChar !== firstChar.toLowerCase()) {
      return replacement.charAt(0).toUpperCase() + replacement.slice(1)
    }
    return replacement
  }

  let out = text

  // 1) "Hoy no estamos atendiendo por hoy" / "Hoy no atendemos por hoy" / "Hoy no hay atención por hoy"
  out = out.replace(
    /\b(hoy)\s*,?\s+(no\s+(?:estamos\s+atendiendo|atendemos|hay\s+atenci[oó]n))\s+por\s+hoy\b/gi,
    (_m, hoyWord: string, middle: string) => `${hoyWord} ${middle}`
  )

  // 2) "(Por )?hoy(,)? (ya )?(cerramos|estamos cerrados|terminamos|no atendemos|no estamos atendiendo|no recibimos nuevos/más pedidos) por hoy"
  out = out.replace(
    /\b((?:por\s+)?hoy)\s*,?\s+((?:ya\s+)?(?:cerramos|estamos\s+cerrad[oa]s|terminamos(?:\s+atenci[oó]n)?|no\s+(?:estamos\s+)?atend(?:emos|iendo)|no\s+(?:estamos\s+)?recib(?:imos|iendo)(?:\s+m[aá]s|\s+nuevos)?\s+pedidos)\s+por\s+hoy)\b/gi,
    (_m, prefix: string, rest: string) => matchCase(prefix, rest)
  )

  return out
}

/**
 * Limpia el texto final que se enviará al cliente. Devuelve `null` si no debe enviarse nada
 * (centinela NO_REPLY, JSON interno filtrado sin mensaje rescatable o texto vacío tras la limpieza).
 * Usado por WhatsApp e Instagram.
 */
export function sanitizeOutgoingAiReply(rawReply?: string | null): string | null {
  const text = String(rawReply || '')
  if (isNoReplySentinel(text)) return null
  let cleaned = stripNoReplyTokens(text)
  if (!cleaned) return null

  const leakCheck = unwrapLeakedIrisJsonEnvelope(cleaned)
  if (leakCheck.isLeakedJson) {
    if (!leakCheck.recoveredMessage || isNoReplySentinel(leakCheck.recoveredMessage)) {
      return null
    }
    cleaned = stripNoReplyTokens(leakCheck.recoveredMessage)
  }

  cleaned = cleanRedundantHoyPhrasing(cleaned).trim()

  return cleaned ? cleaned : null
}

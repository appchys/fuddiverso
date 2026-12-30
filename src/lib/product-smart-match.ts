/**
 * Matching inteligente (fonético en español, raíces sin diminutivos y distancia de Levenshtein)
 * compartido entre el panel de preorden del chat y la resolución de ítems de Iris en servidor.
 * Módulo puro sin dependencias de Firebase ni DOM.
 */

export interface SmartMatchVariantLike {
  name?: string
  price?: number
}

export interface SmartMatchProductLike {
  id?: string
  name: string
  price?: number
  category?: string
  description?: string
  variants?: SmartMatchVariantLike[]
}

export function normalizeSearchBase(input: string): string {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function phoneticSpanish(word: string): string {
  return word
    .replace(/ch/g, 'X')
    .replace(/h/g, '')
    .replace(/X/g, 'ch')
    .replace(/(?:gu|hu|wu|w)/g, 'u')
    .replace(/v/g, 'b')
    .replace(/qu/g, 'k')
    .replace(/c(?=[ei])/g, 's')
    .replace(/c/g, 'k')
    .replace(/z/g, 's')
    .replace(/ll/g, 'y')
    .replace(/([a-z])\1+/g, '$1')
}

export function stripSpanishSuffix(word: string): string {
  if (word.length <= 4) return word
  const stripped = word
    .replace(/(?:citos|citas|cito|cita|sitos|sitas|sito|sita|itos|itas|ito|ita)$/, '')
    .replace(/(?:anes)$/i, 'an')
    .replace(/(?:es|s)$/, '')
  return stripped.length >= 3 ? stripped : word
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m

  const prev = new Array<number>(n + 1)
  const curr = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j

  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j]
  }
  return prev[n]
}

const WHATSAPP_SEARCH_STOPWORDS = new Set([
  'hola', 'buenas', 'buenos', 'dias', 'tardes', 'noches', 'dispone', 'disponen',
  'tiene', 'tienen', 'quiero', 'quisiera', 'deseo', 'dame', 'deme', 'regaleme',
  'por', 'favor', 'porfa', 'porfavor', 'para', 'con', 'sin', 'del', 'las', 'los',
  'una', 'uno', 'unos', 'unas', 'que', 'puede', 'puedes', 'pueden', 'enviar',
  'envio', 'mandar', 'mande', 'pedido', 'pedir', 'ayuda', 'ayudeme', 'gracias',
  'cuanto', 'cuesta', 'vale', 'precio', 'hay', 'aun', 'todavia', 'ahora', 'hoy',
  'unidades', 'unidad', 'porcion', 'porciones',
])

export function scoreTextSmartMatch(
  targetPrimaryText: string,
  targetSecondaryText: string,
  rawQuery: string
): number {
  const cleanQuery = normalizeSearchBase(rawQuery)
  if (!cleanQuery) return 1

  const nameAndVariantsNorm = normalizeSearchBase(targetPrimaryText)
  const fullTextNorm = normalizeSearchBase(`${targetPrimaryText} ${targetSecondaryText}`)

  if (nameAndVariantsNorm && nameAndVariantsNorm === cleanQuery) return 150
  if (nameAndVariantsNorm && nameAndVariantsNorm.includes(cleanQuery)) return 120
  if (fullTextNorm && fullTextNorm.includes(cleanQuery)) return 85

  const rawTokens = cleanQuery.split(' ').filter(Boolean)
  const meaningfulTokens = rawTokens.filter((t) => {
    if (/^\d+$/.test(t)) return true
    return t.length >= 3 && !WHATSAPP_SEARCH_STOPWORDS.has(t)
  })
  const queryTokens =
    meaningfulTokens.length > 0 ? meaningfulTokens : rawTokens.filter((t) => t.length >= 2)
  if (queryTokens.length === 0) return 0

  const primaryWords = nameAndVariantsNorm.split(' ').filter(Boolean)
  const allWords = fullTextNorm.split(' ').filter(Boolean)
  const primaryPhonetic = primaryWords.map((w) => ({
    raw: w,
    phon: phoneticSpanish(w),
    stem: stripSpanishSuffix(phoneticSpanish(w)),
  }))
  const secondaryPhonetic = allWords
    .filter((w) => !primaryWords.includes(w))
    .map((w) => ({
      raw: w,
      phon: phoneticSpanish(w),
      stem: stripSpanishSuffix(phoneticSpanish(w)),
    }))

  let totalScore = 0
  let matchedWordTokens = 0

  for (const token of queryTokens) {
    if (/^\d+$/.test(token)) {
      if (primaryWords.includes(token)) totalScore += 28
      continue
    }

    const qPhon = phoneticSpanish(token)
    const qStem = stripSpanishSuffix(qPhon)
    let bestTokenScore = 0

    const evaluateAgainst = (
      candidates: Array<{ raw: string; phon: string; stem: string }>,
      multiplier: number
    ) => {
      for (const c of candidates) {
        let s = 0
        if (c.raw === token || c.phon === qPhon || c.stem === qStem) {
          s = 65
        } else if (
          (qStem.length >= 3 && (c.phon.includes(qStem) || c.stem.includes(qStem))) ||
          (c.stem.length >= 3 && (qPhon.includes(c.stem) || qStem.includes(c.stem)))
        ) {
          s = 52
        } else if (qStem.length >= 4 && c.stem.length >= 4) {
          const dist = levenshteinDistance(qStem, c.stem)
          const maxLen = Math.max(qStem.length, c.stem.length)
          const similarity = 1 - dist / maxLen
          if (dist <= 1 || (maxLen >= 6 && dist <= 2) || similarity >= 0.68) {
            s = Math.round(48 * similarity)
          } else if (c.phon.length >= qStem.length) {
            const prefix = c.phon.slice(0, qStem.length)
            if (levenshteinDistance(qStem, prefix) <= 1) {
              s = 38
            }
          }
        }
        const weighted = Math.round(s * multiplier)
        if (weighted > bestTokenScore) bestTokenScore = weighted
      }
    }

    evaluateAgainst(primaryPhonetic, 1)
    if (bestTokenScore < 35) evaluateAgainst(secondaryPhonetic, 0.55)

    if (bestTokenScore > 0) {
      matchedWordTokens++
      totalScore += bestTokenScore
    }
  }

  if (matchedWordTokens >= 2) {
    totalScore += matchedWordTokens * 10
  }
  return totalScore
}

export function scoreProductSmartMatch(product: SmartMatchProductLike, rawQuery: string): number {
  const variantNames = (product.variants || []).map((v) => v.name || '')
  const primary = [product.name, ...variantNames].join(' ')
  const secondary = [product.category || '', product.description || ''].join(' ')
  return scoreTextSmartMatch(primary, secondary, rawQuery)
}

export interface SmartCatalogVariant {
  name: string
  price: number
  availableUnits?: number | null
}

export interface SmartCatalogProduct {
  id: string
  name: string
  price: number
  variants: SmartCatalogVariant[]
}

function extractNumericTokens(text: string): string[] {
  return normalizeSearchBase(text)
    .split(' ')
    .filter((t) => /^\d+$/.test(t))
}

/**
 * Resuelve de forma segura un producto y su variante en el catálogo disponible,
 * combinando coincidencia exacta, parcial única y similitud fonética/Levenshtein + números/precio.
 * Si existe ambigüedad real entre variantes (ej. múltiples tamaños sin indicar cuál), devuelve `{ product: undefined }`.
 */
export function resolveCatalogProductAndVariant<P extends SmartCatalogProduct>(
  catalogProducts: P[],
  input: {
    productId?: string | null
    name?: string | null
    variantName?: string | null
    unitPriceHint?: number | null
  }
): { product?: P; variant?: P['variants'][number] } {
  const pid = String(input.productId || '').trim()
  const rawName = String(input.name || '').trim()
  const rawVariant = String(input.variantName || '').trim()
  const unitPriceHint =
    typeof input.unitPriceHint === 'number' && Number.isFinite(input.unitPriceHint) && input.unitPriceHint > 0
      ? input.unitPriceHint
      : null

  let prod: P | undefined = pid ? catalogProducts.find((p) => p.id === pid) : undefined
  let inferredVariant: P['variants'][number] | undefined

  const targetNameNorm = normalizeSearchBase(rawName)
  const targetVarNorm = normalizeSearchBase(rawVariant)

  // 1. Búsqueda exacta y parcial única sobre nombre de producto o nombre de variante
  if (!prod && targetNameNorm) {
    prod = catalogProducts.find((p) => normalizeSearchBase(p.name) === targetNameNorm)

    if (!prod) {
      const variantMatches: Array<{ product: P; variant: P['variants'][number]; exact: boolean }> = []
      for (const candidate of catalogProducts) {
        for (const v of candidate.variants) {
          const vn = normalizeSearchBase(v.name)
          if (!vn) continue
          if (vn === targetNameNorm) {
            variantMatches.push({ product: candidate, variant: v, exact: true })
          } else if (
            targetNameNorm.length >= 4 &&
            (vn.includes(targetNameNorm) || targetNameNorm.includes(vn))
          ) {
            variantMatches.push({ product: candidate, variant: v, exact: false })
          }
        }
      }
      const exactVarMatches = variantMatches.filter((m) => m.exact)
      if (exactVarMatches.length === 1) {
        prod = exactVarMatches[0].product
        inferredVariant = exactVarMatches[0].variant
      } else if (variantMatches.length === 1) {
        prod = variantMatches[0].product
        inferredVariant = variantMatches[0].variant
      } else if (variantMatches.length > 1 && unitPriceHint !== null) {
        const byPrice = variantMatches.filter((m) => Math.abs(m.variant.price - unitPriceHint) <= 0.02)
        if (byPrice.length === 1) {
          prod = byPrice[0].product
          inferredVariant = byPrice[0].variant
        }
      }
    }

    if (!prod && targetNameNorm.length >= 4) {
      const partialProds = catalogProducts.filter((p) => {
        const pn = normalizeSearchBase(p.name)
        return pn.includes(targetNameNorm) || targetNameNorm.includes(pn)
      })
      if (partialProds.length === 1) {
        prod = partialProds[0]
      }
    }
  }

  // 2. Respaldo inteligente fonético/Levenshtein para el producto (ej. "wantanes", "mini wantanws", "aritos")
  const combinedQuery = [rawName, rawVariant].filter(Boolean).join(' ').trim()
  if (!prod && combinedQuery.length >= 3) {
    const scored = catalogProducts
      .map((candidate) => {
        let score = scoreProductSmartMatch(candidate, combinedQuery)
        if (unitPriceHint !== null) {
          const priceMatches =
            candidate.variants.length > 0
              ? candidate.variants.some((v) => Math.abs(v.price - unitPriceHint) <= 0.02)
              : Math.abs(candidate.price - unitPriceHint) <= 0.02
          if (priceMatches) score += 25
        }
        return { candidate, score }
      })
      .filter((x) => x.score >= 48)
      .sort((a, b) => b.score - a.score)

    if (
      scored.length === 1 ||
      (scored.length >= 2 && scored[0].score >= scored[1].score + 18)
    ) {
      prod = scored[0].candidate
    }
  }

  if (!prod) return {}

  if (prod.variants.length === 0) {
    return { product: prod }
  }
  if (prod.variants.length === 1) {
    return { product: prod, variant: prod.variants[0] }
  }
  if (inferredVariant) {
    return { product: prod, variant: inferredVariant }
  }

  // 3. Resolver variante dentro del producto encontrado
  const effectiveVarQuery = rawVariant || rawName
  const normVarQuery = targetVarNorm || targetNameNorm
  if (!normVarQuery && unitPriceHint === null) {
    return {}
  }

  if (normVarQuery) {
    // 3a. Exacta
    const exact = prod.variants.find((v) => normalizeSearchBase(v.name) === normVarQuery)
    if (exact) return { product: prod, variant: exact }

    // 3b. Si la consulta incluye números (ej. "20 wantanes" -> ["20"]), exigir coincidencia exacta de números
    //     para jamás confundir "5 wantancitos" con "15 wantancitos" o "20" con "120".
    const queryNums = extractNumericTokens(normVarQuery)
    if (queryNums.length > 0) {
      const sameNumsVariants = prod.variants.filter((v) => {
        const vNums = extractNumericTokens(v.name)
        return (
          vNums.length === queryNums.length &&
          queryNums.every((qn, idx) => vNums[idx] === qn)
        )
      })
      if (sameNumsVariants.length === 1) {
        return { product: prod, variant: sameNumsVariants[0] }
      }
      if (sameNumsVariants.length > 1) {
        const scoredSameNum = sameNumsVariants
          .map((v) => ({
            v,
            score:
              scoreTextSmartMatch(v.name, prod!.name, effectiveVarQuery) +
              (unitPriceHint !== null && Math.abs(v.price - unitPriceHint) <= 0.02 ? 30 : 0),
          }))
          .sort((a, b) => b.score - a.score)
        if (scoredSameNum[0].score >= (scoredSameNum[1]?.score || 0) + 15) {
          return { product: prod, variant: scoredSameNum[0].v }
        }
      }
    }

    // 3c. Substring parcial única (solo cuando NO contradice números)
    if (queryNums.length === 0) {
      const partial = prod.variants.filter((v) => {
        const vn = normalizeSearchBase(v.name)
        return vn.includes(normVarQuery) || normVarQuery.includes(vn)
      })
      if (partial.length === 1) {
        return { product: prod, variant: partial[0] }
      }
    }

    // 3d. Similitud fonética/Levenshtein única entre variantes (respetando números si los hay)
    const candidateVariants =
      queryNums.length > 0
        ? prod.variants.filter((v) => {
            const vNums = extractNumericTokens(v.name)
            return queryNums.every((qn) => vNums.includes(qn))
          })
        : prod.variants

    const scoredVars = candidateVariants
      .map((v) => ({
        v,
        score:
          scoreTextSmartMatch(v.name, '', effectiveVarQuery) +
          (unitPriceHint !== null && Math.abs(v.price - unitPriceHint) <= 0.02 ? 30 : 0),
      }))
      .filter((x) => x.score >= 48)
      .sort((a, b) => b.score - a.score)

    if (
      scoredVars.length === 1 ||
      (scoredVars.length >= 2 && scoredVars[0].score >= scoredVars[1].score + 18)
    ) {
      return { product: prod, variant: scoredVars[0].v }
    }
  }

  // 3e. Desempate final exclusivo por precio unitario si solo una variante tiene ese precio exacto
  if (unitPriceHint !== null) {
    const byPriceOnly = prod.variants.filter((v) => Math.abs(v.price - unitPriceHint) <= 0.01)
    if (byPriceOnly.length === 1) {
      return { product: prod, variant: byPriceOnly[0] }
    }
  }

  return {}
}

export interface ParsedWhatsAppCatalogLine {
  quantity: number
  rawName: string
  unitPrice: number | null
}

/**
 * Extrae las líneas estructuradas de un mensaje de carrito del catálogo nativo de WhatsApp Business:
 * `🛒 Pedido del catálogo de WhatsApp (1 ítem):\n• 1x 30 wantancitos ($5.50)\nTotal catálogo: $5.50`
 */
export function parseWhatsAppCatalogOrderMessage(rawText: unknown): ParsedWhatsAppCatalogLine[] {
  const text = String(rawText ?? '').trim()
  if (!text || !/pedido\s+del\s+cat[aá]logo\s+de\s+whatsapp/i.test(text)) return []

  const lines = text.split(/\r?\n/)
  const parsed: ParsedWhatsAppCatalogLine[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('•') && !trimmed.startsWith('-')) continue
    const body = trimmed.replace(/^[•\-]\s*/, '').trim()
    if (!body) continue

    const m = body.match(/^(?:(\d{1,2})\s*x\s+)?(.+?)(?:\s*\(\$\s*(\d+(?:[.,]\d{1,2})?)(?:\s*c\/u)?\))?$/i)
    if (!m) continue
    const qty = m[1] ? Math.max(1, Math.min(99, parseInt(m[1], 10))) : 1
    const rawName = String(m[2] || '').trim()
    const unitPrice = m[3] ? parseFloat(m[3].replace(',', '.')) : null
    if (!rawName) continue
    parsed.push({
      quantity: qty,
      rawName,
      unitPrice: unitPrice !== null && Number.isFinite(unitPrice) ? unitPrice : null,
    })
  }
  return parsed
}

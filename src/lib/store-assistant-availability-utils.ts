export interface ProductAvailabilityCandidate {
  id: string
  legacyId?: string
  name: string
  isAvailable?: boolean | string
  autoHideByStock?: boolean
  isStockAvailable?: boolean
  variants?: Array<{
    id?: string
    name?: string
    isAvailable?: boolean | string
    autoHideByStock?: boolean
    isStockAvailable?: boolean
    [key: string]: any
  }>
}

export interface ProductAvailabilityActionInput {
  productId?: string
  productName?: string
  variantName?: string
  isAvailable?: boolean
}

export type ResolveProductAvailabilityResult =
  | {
      status: 'resolved'
      product: ProductAvailabilityCandidate
    }
  | {
      status: 'not_found'
      requestedLabel: string
    }
  | {
      status: 'multiple_matches'
    }
  | {
      status: 'clarify'
      choices: ProductAvailabilityCandidate[]
    }

export interface ProductAvailabilityUpdatePlan {
  shouldUpdate: boolean
  alreadyInState: boolean
  currentStateLabel: string
  switchedFromStockToManual: boolean
  updateFields?: {
    isAvailable: boolean
    autoHideByStock?: boolean
  }
}

export interface VariantAvailabilityUpdatePlan<
  TVariant extends {
    isAvailable?: boolean | string
    autoHideByStock?: boolean
    isStockAvailable?: boolean
    [key: string]: any
  },
> {
  shouldUpdate: boolean
  alreadyInState: boolean
  currentStateLabel: string
  switchedFromStockToManual: boolean
  nextVariant?: TVariant & {
    isAvailable: boolean
    autoHideByStock?: boolean
  }
}

/**
 * Normaliza texto para comparaciones y búsqueda sin tildes ni puntuación.
 */
export function normalizeAssistantSearchText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeForActionDetection(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[*_~`]/g, '')
    .toLowerCase()
    .trim()
}

/**
 * Detecta si el mensaje de una tienda indica una apertura tardía o cierre temporal
 * hasta una hora específica de HOY (estrictamente futura respecto a `nowEcuadorMinutes`),
 * como "La tienda abre a las 14:30", "hoy abrimos a las 3 pm" o "mantén cerrada hasta las 14:30".
 *
 * Retorna `null` si pide un cambio de horario semanal recurrente, apertura inmediata
 * o una hora que ya pasó.
 */
export function detectDelayedOpeningTimeFromText(
  incomingText: string,
  nowEcuadorMinutes: number
): { hh: number; mm: number; hhmm: string } | null {
  const raw = String(incomingText || '')
  if (!raw.trim() || !Number.isFinite(nowEcuadorMinutes)) return null

  const normalized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

  const flatForGuard = normalized.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()

  // Excluir cambios de horario semanal recurrente
  if (
    /\b(?:todos\s+los\s+(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)|cada\s+(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)|horario\s+(?:semanal|recurrente|fijo))\b/.test(
      flatForGuard
    )
  ) {
    return null
  }

  // Excluir aperturas inmediatas
  if (
    /\b(?:abre|abrimos|abrir|abro)(?:\s+la\s+tienda)?\s+(?:ahora|ya|de\s+una|en\s+este\s+momento|inmediatamente)\b/.test(
      flatForGuard
    ) ||
    /\bya\s+(?:abre|abrimos|abro|esta\s+abierta)\b/.test(flatForGuard)
  ) {
    return null
  }

  const timePattern =
    '(\\d{1,2})(?:[:hH.](\\d{2}))?(?:\\s*(a\\.?\\s*m\\.?|p\\.?\\s*m\\.?|de\\s+la\\s+tarde|de\\s+la\\s+noche|de\\s+la\\s+manana))?'

  const patterns: RegExp[] = [
    new RegExp(
      `\\b(?:volvemos\\s+a\\s+abrir|empezamos\\s+a\\s+atender|abre|abrimos|abro|abrir|abrire|abriremos|reabrimos|reabre|atendemos)\\b[^\\n]{0,25}?\\b(?:a\\s+las?|desde\\s+las?)\\s+${timePattern}(?=\\b|\\s|$|[,;!?])`,
      'i'
    ),
    new RegExp(
      `\\b(?:mantener\\s+cerrad[ao]|manten\\s+cerrad[ao]|cerrad[ao]|cierra)\\b[^\\n]{0,25}?\\bhasta\\s+las?\\s+${timePattern}(?=\\b|\\s|$|[,;!?])`,
      'i'
    ),
  ]

  const lines = normalized.split(/\r?\n/)
  for (const line of lines) {
    const trimmedLine = line.trim()
    if (!trimmedLine) continue
    for (const re of patterns) {
      const m = trimmedLine.match(re)
      if (!m) continue

      let hh = Number(m[1])
      const mm = m[2] !== undefined ? Number(m[2]) : 0
      const rawMeridiem = (m[3] || '').replace(/\s+/g, ' ').trim()

      if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
        continue
      }

      const isPm =
        rawMeridiem === 'pm' ||
        rawMeridiem === 'p.m.' ||
        rawMeridiem === 'p.m' ||
        rawMeridiem === 'p. m.' ||
        rawMeridiem === 'de la tarde' ||
        rawMeridiem === 'de la noche'
      const isAm =
        rawMeridiem === 'am' ||
        rawMeridiem === 'a.m.' ||
        rawMeridiem === 'a.m' ||
        rawMeridiem === 'a. m.' ||
        rawMeridiem === 'de la manana'

      if (isPm && hh >= 1 && hh <= 11) {
        hh += 12
      } else if (isAm && hh === 12) {
        hh = 0
      } else if (!isPm && !isAm && hh >= 1 && hh <= 11) {
        const asAm = hh * 60 + mm
        const asPm = (hh + 12) * 60 + mm
        if (asAm <= nowEcuadorMinutes && asPm > nowEcuadorMinutes) {
          hh += 12
        }
      }

      if (hh < 0 || hh > 23) continue

      const candidateMinutes = hh * 60 + mm
      if (candidateMinutes > nowEcuadorMinutes) {
        return {
          hh,
          mm,
          hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
        }
      }
    }
  }

  return null
}

/**
 * Detecta si la respuesta del asistente afirma haber ejecutado un cambio real
 * en el sistema (cerrar/abrir tienda, ocultar/mostrar productos, actualizar pedidos, etc.).
 *
 * Opera sobre texto normalizado sin tildes para evitar el fallo clásico de `\b`
 * en expresiones regulares JavaScript con vocales acentuadas (ej. `oculté\b`).
 */
export function replyClaimsStoreActionExecuted(
  replyText: string,
  options?: { hasMemoryOps?: boolean }
): boolean {
  const text = String(replyText || '').trim()
  if (!text) return false

  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)

  const negationRe =
    /\b(?:no\s+(?:pude|se\s+pudo|logre|alcance|tengo\s+permiso|ejecute|cerre|abri|actualice|registre|cree|cambie|cancele|oculte|mostre|marque|ajuste|asigne|active|desactive|habilite|deshabilite|restaure|modifique|elimine|pause|reactive|hice\s+ningun\s+cambio)|sin\s+(?:cerrar|abrir|modificar|cambiar|registrar|actualizar|ocultar|mostrar|activar|desactivar)|todavia\s+no|aun\s+no)\b/

  const conditionalRe =
    /\b(?:si\s+(?:quieres|deseas|prefieres|me\s+confirmas|necesitas)|cuando\s+(?:quieras|desees)|para\s+(?:poder\s+)?(?:cerrar|abrir|actualizar|registrar|cambiar|ocultar|mostrar)|voy\s+a\s+necesitar|antes\s+de\s+(?:cerrar|abrir|crear|registrar|cambiar|ocultar|mostrar)|te\s+gustaria\s+que|quieres\s+que|avisame\s+si\s+quieres)\b/

  const alreadyStateRe = /\bya\s+(?:estaba|figuraba|se\s+encontraba)\b/

  const memoryMentionRe = /\b(?:recuerdo|recuerdos|memoria)\b/

  const claimPatterns: RegExp[] = [
    /\b(?:ya\s+)?procedi\s+a\s+(?:cerrar|abrir|actualizar|registrar|crear|cambiar|cancelar|marcar|ajustar|asignar|ocultar|mostrar|activar|desactivar|habilitar|deshabilitar|restaurar|pausar|reactivar|eliminar)\b/,
    /\b(?:he|ya\s+he|ya)\s+(?:cerrado|abierto|actualizado|registrado|creado|cambiado|cancelado|marcado|ajustado|asignado|ocultado|mostrado|activado|desactivado|habilitado|deshabilitado|restaurado|modificado|eliminado|pausado|reactivado)\b/,
    /\b(?:ya\s+|listo[,!.\s]+(?:[a-z0-9\s]{0,24}[,!.\s]+)?(?:ya\s+)?|acabo\s+de\s+)(?:(?:lo|la|los|las|te\s+lo|te\s+la|te\s+los|te\s+las)\s+)?(?:cerre|abri|actualice|registre|cree|cambie|cancele|marque|ajuste|asigne|oculte|mostre|active|desactive|habilite|deshabilite|restaure|modifique|elimine|pause|reactive)\b/,
    /^(?:(?:listo|perfecto|entendido|hecho|genial)[,!.\s]+(?:[a-z0-9\s]{0,24}[,!.\s]+)?)?(?:ya\s+)?(?:(?:lo|la|los|las)\s+)?(?:cerre|abri|actualice|registre|cambie|cancele|marque|ajuste|asigne|oculte|mostre|active|desactive|habilite|deshabilite|restaure|modifique|elimine|pause|reactive)\b/,
    /\bacabo\s+de\s+(?:cerrar|abrir|actualizar|registrar|crear|cambiar|cancelar|marcar|ajustar|asignar|ocultar|mostrar|activar|desactivar|habilitar|deshabilitar|restaurar|modificar|eliminar|pausar|reactivar)\b/,
    /\bse\s+(?:oculto|cerro|abrio|actualizo|registro|creo|cambio|cancelo|marco|ajusto|asigno|mostro|activo|desactivo|habilito|deshabilito|restauro|modifico|elimino|pauso|reactivo)\b/,
    /\b(?:ya\s+)?quedo\s+(?:cerrad[oa]|abiert[oa]|actualizad[oa]|registrad[oa]|cread[oa]|cambiad[oa]|cancelad[oa]|marcad[oa]|ajustad[oa]|asignad[oa]|ocult[oa]|ocultado|visible|disponible|agotad[oa]|activad[oa]|desactivad[oa]|habilitad[oa]|deshabilitad[oa]|restaurad[oa]|modificad[oa]|eliminad[oa]|pausad[oa]|reactivad[oa]|list[oa]\s+el\s+cambio)\b/,
    /\btienda\s+(?:ya\s+)?(?:quedo\s+|esta\s+)?(?:cerrada|abierta)\s+(?:por\s+hoy|manualmente|por\s+el\s+dia|hasta|debido\s+a|por\s+motivo)\b/,
    /\b(?:restaure|se\s+restauro)\s+(?:la\s+tienda\s+a\s+|el\s+)?horario\s+automatico\b/,
    /\b(?:ya\s+|he\s+)?(?:guarde|guardado)\s+(?:la\s+regla|el\s+cambio|el\s+horario|el\s+producto|el\s+pedido)\b/,
    /\bregla\s+guardada\b/,
  ]

  const generalSaveRe = /\b(?:he|ya)\s+guardado\b|\bya\s+guarde\b/

  return sentences.some((sentence) => {
    if (sentence.startsWith('¿') || sentence.endsWith('?')) return false
    const norm = normalizeForActionDetection(sentence)
    if (!norm) return false
    if (negationRe.test(norm)) return false
    if (conditionalRe.test(norm)) return false
    if (alreadyStateRe.test(norm)) return false

    if (claimPatterns.some((re) => re.test(norm))) {
      return true
    }

    if (generalSaveRe.test(norm)) {
      if (options?.hasMemoryOps && memoryMentionRe.test(norm)) {
        return false
      }
      return true
    }

    return false
  })
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Resuelve qué producto del catálogo corresponde a UNA acción `set_product_availability`,
 * preservando la identidad de cada acción en lotes multi-producto y evitando confundir
 * nombres con prefijo común (ej. "Salsa de queso" vs "Salsa de queso Spezia").
 */
export function resolveProductAvailabilityTarget(params: {
  products: ProductAvailabilityCandidate[]
  action: ProductAvailabilityActionInput
  allBatchActions?: ProductAvailabilityActionInput[]
  currentBatchIndex?: number
  incomingText: string
  previousAssistantText?: string
}): ResolveProductAvailabilityResult {
  const {
    products,
    action,
    allBatchActions = [],
    currentBatchIndex,
    incomingText,
    previousAssistantText = '',
  } = params

  const productId = String(action.productId || '').trim()
  const actionNameNorm = normalizeAssistantSearchText(String(action.productName || ''))
  const requestedText = normalizeAssistantSearchText(incomingText)

  // Paso A: Resolución inicial para ESTA acción
  let selected = products.find((p) => p.id === productId)
  if (!selected) {
    const matches = products.filter((p) => {
      const legacyMatch = Boolean(productId && p.legacyId && p.legacyId.trim() === productId)
      const exactNameMatch =
        actionNameNorm.length > 0 && normalizeAssistantSearchText(p.name) === actionNameNorm
      return legacyMatch || exactNameMatch
    })
    if (matches.length !== 1) {
      return matches.length > 1
        ? { status: 'multiple_matches' }
        : {
            status: 'not_found',
            requestedLabel: action.productName ? `"${action.productName}"` : productId,
          }
    }
    selected = matches[0]
  }

  // Paso B: Upgrade por prefijo seguro sin sobrescribir objetivos de otras acciones del lote
  const selectedNorm = normalizeAssistantSearchText(selected.name)
  const otherBatchTargetIds = new Set<string>()
  const otherBatchTargetNames = new Set<string>()

  allBatchActions.forEach((otherAction, idx) => {
    if (currentBatchIndex !== undefined && idx === currentBatchIndex) return
    if (currentBatchIndex === undefined && otherAction === action) return
    const otherId = String(otherAction.productId || '').trim()
    const otherNameNorm = normalizeAssistantSearchText(String(otherAction.productName || ''))
    if (otherId) otherBatchTargetIds.add(otherId)
    if (otherNameNorm) otherBatchTargetNames.add(otherNameNorm)
  })

  if (selectedNorm && requestedText) {
    const moreSpecificMatches = products.filter((other) => {
      if (other.id === selected!.id) return false
      const otherNorm = normalizeAssistantSearchText(other.name)
      if (!otherNorm || !otherNorm.startsWith(`${selectedNorm} `)) return false
      if (!requestedText.includes(otherNorm)) return false
      if (otherBatchTargetIds.has(other.id) || otherBatchTargetNames.has(otherNorm)) return false
      const remainder = requestedText
        .replace(new RegExp(escapeRegExp(otherNorm), 'g'), ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (remainder.includes(selectedNorm)) return false
      return true
    })

    if (moreSpecificMatches.length === 1) {
      selected = moreSpecificMatches[0]
    }
  }

  // Paso C: Aclaración por ambigüedad de prefijo
  const finalNorm = normalizeAssistantSearchText(selected.name)
  const relatedProducts = products.filter((p) => {
    const nameNorm = normalizeAssistantSearchText(p.name)
    return nameNorm === finalNorm || nameNorm.startsWith(`${finalNorm} `)
  })
  const hasUnmentionedSimilar = relatedProducts.some((p) => {
    const nameNorm = normalizeAssistantSearchText(p.name)
    return nameNorm !== finalNorm && !requestedText.includes(nameNorm)
  })
  const isAnsweringClarification = normalizeAssistantSearchText(previousAssistantText).includes(
    'encontre varios productos con nombres similares'
  )

  if (
    relatedProducts.length > 1 &&
    hasUnmentionedSimilar &&
    !isAnsweringClarification &&
    !String(action.variantName || '').trim()
  ) {
    return {
      status: 'clarify',
      choices: relatedProducts.slice(0, 6),
    }
  }

  return {
    status: 'resolved',
    product: selected,
  }
}

/**
 * Calcula el update exacto en Firestore para un producto.
 * Al ocultar un producto que está considerando stock (`autoHideByStock: true`),
 * siempre aplica "Ocultar (Manual)" (`{ isAvailable: false, autoHideByStock: false }`).
 */
export function computeProductAvailabilityUpdate(
  product: Pick<ProductAvailabilityCandidate, 'isAvailable' | 'autoHideByStock' | 'isStockAvailable'>,
  targetIsAvailable: boolean
): ProductAvailabilityUpdatePlan {
  const isManuallyUnavailable =
    product.isAvailable === false || product.isAvailable === 'false'
  const isAutoHide = Boolean(product.autoHideByStock)
  const isHiddenByStock = isAutoHide && product.isStockAvailable === false

  if (targetIsAvailable === false) {
    if (isManuallyUnavailable && !isAutoHide) {
      return {
        shouldUpdate: false,
        alreadyInState: true,
        currentStateLabel: 'oculto/no disponible',
        switchedFromStockToManual: false,
      }
    }
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: isHiddenByStock
        ? 'oculto por stock'
        : isManuallyUnavailable
          ? 'oculto con control por stock activo'
          : 'visible/disponible',
      switchedFromStockToManual: isAutoHide,
      updateFields: {
        isAvailable: false,
        autoHideByStock: false,
      },
    }
  }

  if (!isManuallyUnavailable && !isHiddenByStock) {
    return {
      shouldUpdate: false,
      alreadyInState: true,
      currentStateLabel: 'visible/disponible',
      switchedFromStockToManual: false,
    }
  }

  if (isHiddenByStock) {
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: 'oculto por stock',
      switchedFromStockToManual: true,
      updateFields: {
        isAvailable: true,
        autoHideByStock: false,
      },
    }
  }

  return {
    shouldUpdate: true,
    alreadyInState: false,
    currentStateLabel: 'oculto/no disponible',
    switchedFromStockToManual: false,
    updateFields: {
      isAvailable: true,
    },
  }
}

/**
 * Calcula el update exacto para una variante.
 * Al ocultar una variante que considera stock (propio o heredado del producto),
 * siempre aplica "Ocultar (Manual)" (`{ ...variant, isAvailable: false, autoHideByStock: false }`).
 */
export function computeVariantAvailabilityUpdate<
  TVariant extends {
    isAvailable?: boolean | string
    autoHideByStock?: boolean
    isStockAvailable?: boolean
    [key: string]: any
  },
>(
  productAutoHideByStock: boolean,
  variant: TVariant,
  targetIsAvailable: boolean
): VariantAvailabilityUpdatePlan<TVariant> {
  const isVarManuallyUnavailable =
    variant.isAvailable === false || variant.isAvailable === 'false'
  const isVarAutoHide =
    variant.autoHideByStock !== undefined
      ? Boolean(variant.autoHideByStock)
      : Boolean(productAutoHideByStock)
  const isVarHiddenByStock = isVarAutoHide && variant.isStockAvailable === false

  if (targetIsAvailable === false) {
    if (isVarManuallyUnavailable && !isVarAutoHide) {
      return {
        shouldUpdate: false,
        alreadyInState: true,
        currentStateLabel: 'oculto/no disponible',
        switchedFromStockToManual: false,
      }
    }
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: isVarHiddenByStock
        ? 'oculto por stock'
        : isVarManuallyUnavailable
          ? 'oculto con control por stock activo'
          : 'visible/disponible',
      switchedFromStockToManual: isVarAutoHide,
      nextVariant: {
        ...variant,
        isAvailable: false,
        autoHideByStock: false,
      },
    }
  }

  if (!isVarManuallyUnavailable && !isVarHiddenByStock) {
    return {
      shouldUpdate: false,
      alreadyInState: true,
      currentStateLabel: 'visible/disponible',
      switchedFromStockToManual: false,
    }
  }

  if (isVarHiddenByStock) {
    return {
      shouldUpdate: true,
      alreadyInState: false,
      currentStateLabel: 'oculto por stock',
      switchedFromStockToManual: true,
      nextVariant: {
        ...variant,
        isAvailable: true,
        autoHideByStock: false,
      },
    }
  }

  return {
    shouldUpdate: true,
    alreadyInState: false,
    currentStateLabel: 'oculto/no disponible',
    switchedFromStockToManual: false,
    nextVariant: {
      ...variant,
      isAvailable: true,
    },
  }
}

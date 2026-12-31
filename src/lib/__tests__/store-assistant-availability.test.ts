import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeProductAvailabilityUpdate,
  computeVariantAvailabilityUpdate,
  detectDelayedOpeningTimeFromText,
  replyClaimsStoreActionExecuted,
  resolveProductAvailabilityTarget,
  type ProductAvailabilityActionInput,
  type ProductAvailabilityCandidate,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../store-assistant-availability-utils.ts'

test('Regresión Munchys: detecta "Ya oculté *Korokkes*" y verbos en pasado con tilde', () => {
  assert.equal(
    replyClaimsStoreActionExecuted(
      '¡Listo, Munchys! Ya oculté *Korokkes* de tu menú para que no aparezca disponible por ahora. ✅'
    ),
    true
  )

  const claimedReplies = [
    'Oculté *Korokkes* de tu menú.',
    'Listo, ya cerré la tienda por hoy.',
    'Ya abrí la tienda nuevamente.',
    'Actualicé el horario de entrega.',
    'Ya marqué el pedido como entregado.',
    'Desactivé ese producto del menú.',
    'Ya activé el producto.',
    'Pausé a Iris en ese chat.',
    'Reactivé a Iris para ese cliente.',
    'Eliminé la regla aprendida.',
    'Ajusté el stock a 20 unidades.',
    'Cambié el tiempo de entrega a 45 min.',
    'Cancelé el pedido.',
    'Mostré nuevamente los Korokkes.',
    'Se ocultó el producto del menú.',
    'Acabo de ocultar *Korokkes*.',
    'Ya quedó oculto el producto.',
    'Guardé la regla para Iris.',
    'Regla guardada correctamente.',
  ]

  for (const reply of claimedReplies) {
    assert.equal(
      replyClaimsStoreActionExecuted(reply),
      true,
      `Debió detectar afirmación de acción ejecutada en: "${reply}"`
    )
  }
})

test('replyClaimsStoreActionExecuted: sin falsos positivos en preguntas, negaciones, estado previo o memoria', () => {
  const safeReplies = [
    '¿Quieres que oculte los Korokkes?',
    'No pude ocultar *Korokkes* porque hubo un problema.',
    'Si quieres, puedo ocultar *Korokkes* por ti.',
    'Pistacho con chocolate ya estaba oculto/no disponible. No hice ningún cambio.',
    'Anotado.',
    'No hice ningún cambio todavía.',
    'Para poder ocultar el producto necesito que me confirmes cuál es.',
    '¡Excelente, Munchys! Todo listo entonces para arrancar con todo hoy. 🚀',
    '¡Perfecto, Vanesa! 💖 Cualquier otra cosa que necesites me avisas de una.',
    'Todavía no cerré la tienda.',
    'Antes de ocultar el producto, dime cuál prefieres.',
    'Aún no actualicé el horario.',
  ]

  for (const reply of safeReplies) {
    assert.equal(
      replyClaimsStoreActionExecuted(reply),
      false,
      `No debió dar falso positivo en: "${reply}"`
    )
  }

  assert.equal(
    replyClaimsStoreActionExecuted('Ya guardé el recuerdo en mi memoria.', { hasMemoryOps: true }),
    false
  )
  assert.equal(
    replyClaimsStoreActionExecuted('Ya guardé la regla para Iris.', { hasMemoryOps: true }),
    true
  )
  assert.equal(
    replyClaimsStoreActionExecuted('Ya oculté *Korokkes* de tu menú.', { hasMemoryOps: true }),
    true
  )
})

test('Regresión Cinnahousec: lote con "Pistacho roll" y "Pistacho con chocolate" no se sobrescribe', () => {
  const products: ProductAvailabilityCandidate[] = [
    { id: '5hagWCoBzkut7hBPOnMg', name: 'Pistacho roll', isAvailable: true },
    { id: 'iJWX4vISbonZIilkkJe9', name: 'Pistacho con chocolate', isAvailable: true },
    { id: '9O301IgKUpo5rY00Lhr9', name: 'Roll de chocolate', isAvailable: true },
  ]
  const incomingText = 'La tienda abre a las 14:30\nOculta pistacho roll\nY pistacho con chocolate'
  const action1: ProductAvailabilityActionInput = {
    productId: '5hagWCoBzkut7hBPOnMg',
    productName: 'Pistacho roll',
    isAvailable: false,
  }
  const action2: ProductAvailabilityActionInput = {
    productId: 'iJWX4vISbonZIilkkJe9',
    productName: 'Pistacho con chocolate',
    isAvailable: false,
  }

  const res1 = resolveProductAvailabilityTarget({
    products,
    action: action1,
    allBatchActions: [action2],
    incomingText,
  })
  const res2 = resolveProductAvailabilityTarget({
    products,
    action: action2,
    allBatchActions: [action1],
    incomingText,
  })

  assert.equal(res1.status, 'resolved')
  assert.equal(res1.status === 'resolved' && res1.product.id, '5hagWCoBzkut7hBPOnMg')
  assert.equal(res2.status, 'resolved')
  assert.equal(res2.status === 'resolved' && res2.product.id, 'iJWX4vISbonZIilkkJe9')
})

test('Protección de prefijos: redirige a más específico, pide aclaración y evita bucles', () => {
  const products: ProductAvailabilityCandidate[] = [
    { id: 's1', name: 'Salsa de queso', isAvailable: true },
    { id: 's2', name: 'Salsa de queso Spezia', isAvailable: true },
  ]

  // Caso 1: el modelo mandó el ID de "Salsa de queso", pero el usuario pidió "Salsa de queso Spezia"
  const upgraded = resolveProductAvailabilityTarget({
    products,
    action: { productId: 's1', productName: 'Salsa de queso', isAvailable: false },
    allBatchActions: [],
    incomingText: 'Oculta Salsa de queso Spezia',
  })
  assert.equal(upgraded.status, 'resolved')
  assert.equal(upgraded.status === 'resolved' && upgraded.product.id, 's2')

  // Caso 2: el usuario solo dijo "Salsa de queso" y existe "Salsa de queso Spezia" -> aclarar
  const clarify = resolveProductAvailabilityTarget({
    products,
    action: { productId: 's1', productName: 'Salsa de queso', isAvailable: false },
    allBatchActions: [],
    incomingText: 'Oculta Salsa de queso',
  })
  assert.equal(clarify.status, 'clarify')
  assert.equal(clarify.status === 'clarify' && clarify.choices.length, 2)

  // Caso 3: respuesta a aclaración previa -> resolver sin volver a preguntar
  const resolvedAfterClarify = resolveProductAvailabilityTarget({
    products,
    action: { productId: 's1', productName: 'Salsa de queso', isAvailable: false },
    allBatchActions: [],
    incomingText: 'Salsa de queso',
    previousAssistantText:
      'Encontré varios productos con nombres similares:\n• Salsa de queso (visible)\n• Salsa de queso Spezia (visible)\n¿Cuál quieres ocultar o volver a mostrar? No hice ningún cambio todavía.',
  })
  assert.equal(resolvedAfterClarify.status, 'resolved')
  assert.equal(resolvedAfterClarify.status === 'resolved' && resolvedAfterClarify.product.id, 's1')

  // Caso 4: lote pidiendo ambos explícitamente -> resuelve ambos sin sobrescribir
  const batchA: ProductAvailabilityActionInput = {
    productId: 's1',
    productName: 'Salsa de queso',
    isAvailable: false,
  }
  const batchB: ProductAvailabilityActionInput = {
    productId: 's2',
    productName: 'Salsa de queso Spezia',
    isAvailable: false,
  }
  const bothText = 'Oculta Salsa de queso y Salsa de queso Spezia'
  const rA = resolveProductAvailabilityTarget({
    products,
    action: batchA,
    allBatchActions: [batchB],
    incomingText: bothText,
  })
  const rB = resolveProductAvailabilityTarget({
    products,
    action: batchB,
    allBatchActions: [batchA],
    incomingText: bothText,
  })
  assert.equal(rA.status, 'resolved')
  assert.equal(rA.status === 'resolved' && rA.product.id, 's1')
  assert.equal(rB.status, 'resolved')
  assert.equal(rB.status === 'resolved' && rB.product.id, 's2')
})

test('Ocultar Manual con stock en productos y variantes', () => {
  // Producto visible con autoHideByStock: true -> Ocultar Manual
  const p1 = computeProductAvailabilityUpdate(
    { isAvailable: true, autoHideByStock: true, isStockAvailable: true },
    false
  )
  assert.equal(p1.shouldUpdate, true)
  assert.equal(p1.switchedFromStockToManual, true)
  assert.deepEqual(p1.updateFields, { isAvailable: false, autoHideByStock: false })

  // Producto oculto por stock -> Ocultar Manual (evita reaparición al reponer stock)
  const p2 = computeProductAvailabilityUpdate(
    { isAvailable: true, autoHideByStock: true, isStockAvailable: false },
    false
  )
  assert.equal(p2.shouldUpdate, true)
  assert.equal(p2.switchedFromStockToManual, true)
  assert.deepEqual(p2.updateFields, { isAvailable: false, autoHideByStock: false })

  // Estado híbrido (isAvailable: false con autoHideByStock: true) -> desactivar control por stock
  const p3 = computeProductAvailabilityUpdate(
    { isAvailable: false, autoHideByStock: true, isStockAvailable: true },
    false
  )
  assert.equal(p3.shouldUpdate, true)
  assert.equal(p3.switchedFromStockToManual, true)
  assert.deepEqual(p3.updateFields, { isAvailable: false, autoHideByStock: false })

  // Producto ya oculto manualmente -> no requiere cambio
  const p4 = computeProductAvailabilityUpdate(
    { isAvailable: false, autoHideByStock: false, isStockAvailable: true },
    false
  )
  assert.equal(p4.shouldUpdate, false)
  assert.equal(p4.alreadyInState, true)

  // Producto oculto por stock + mostrar -> Mostrar Manual
  const p5 = computeProductAvailabilityUpdate(
    { isAvailable: true, autoHideByStock: true, isStockAvailable: false },
    true
  )
  assert.equal(p5.shouldUpdate, true)
  assert.equal(p5.switchedFromStockToManual, true)
  assert.deepEqual(p5.updateFields, { isAvailable: true, autoHideByStock: false })

  // Variante con autoHideByStock propio -> Ocultar Manual
  const v1 = computeVariantAvailabilityUpdate(
    false,
    { id: 'v1', name: '3 Korokkes', isAvailable: true, autoHideByStock: true, isStockAvailable: true },
    false
  )
  assert.equal(v1.shouldUpdate, true)
  assert.equal(v1.switchedFromStockToManual, true)
  assert.equal(v1.nextVariant?.isAvailable, false)
  assert.equal(v1.nextVariant?.autoHideByStock, false)

  // Variante que hereda autoHideByStock del producto -> Ocultar Manual
  const v2 = computeVariantAvailabilityUpdate(
    true,
    { id: 'v2', name: '12 tequeños', isAvailable: true, isStockAvailable: true },
    false
  )
  assert.equal(v2.shouldUpdate, true)
  assert.equal(v2.switchedFromStockToManual, true)
  assert.equal(v2.nextVariant?.isAvailable, false)
  assert.equal(v2.nextVariant?.autoHideByStock, false)
})

test('Regresión Cinnahouse: detectDelayedOpeningTimeFromText detecta apertura tardía y cierre temporal', () => {
  // Caso exacto Cinnahouse a las 13:16 (796 min)
  assert.deepEqual(
    detectDelayedOpeningTimeFromText(
      'La tienda abre a las 14:30\nOculta pistacho roll\nY pistacho con chocolate',
      13 * 60 + 16
    ),
    { hh: 14, mm: 30, hhmm: '14:30' }
  )

  // Formato 12h sin am/pm inferido a PM cuando AM ya pasó
  assert.deepEqual(
    detectDelayedOpeningTimeFromText('abrimos a las 2:30', 13 * 60 + 16),
    { hh: 14, mm: 30, hhmm: '14:30' }
  )

  // Formato con "pm"
  assert.deepEqual(
    detectDelayedOpeningTimeFromText('hoy abrimos a las 3 pm', 11 * 60),
    { hh: 15, mm: 0, hhmm: '15:00' }
  )

  // Formato con "h"
  assert.deepEqual(
    detectDelayedOpeningTimeFromText('abre a las 15h00', 13 * 60 + 16),
    { hh: 15, mm: 0, hhmm: '15:00' }
  )

  // Cierre temporal hasta una hora
  assert.deepEqual(
    detectDelayedOpeningTimeFromText('mantén cerrada hasta las 14:30', 13 * 60 + 16),
    { hh: 14, mm: 30, hhmm: '14:30' }
  )

  // No falsos positivos
  assert.equal(detectDelayedOpeningTimeFromText('abre la tienda', 13 * 60 + 16), null)
  assert.equal(detectDelayedOpeningTimeFromText('abre ahora', 13 * 60 + 16), null)
  assert.equal(detectDelayedOpeningTimeFromText('ya abrimos', 13 * 60 + 16), null)
  assert.equal(detectDelayedOpeningTimeFromText('abre a las 13:00', 13 * 60 + 16), null)
  assert.equal(detectDelayedOpeningTimeFromText('todos los lunes abre a las 14:30', 10 * 60), null)
})

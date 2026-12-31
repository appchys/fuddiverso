import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculateManualStatusExpiryEcuador,
  computeProductAvailabilityUpdate,
  computeVariantAvailabilityUpdate,
  detectDelayedOpeningTimeFromText,
  detectFullDayCloseFromText,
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

test('Regresión CinnaHouse 31-dic: "Cerrar tienda por hoy" ANTES de la hora de apertura NO expira al abrir', () => {
  const cinnaSchedule = {
    monday: { isOpen: true, open: '13:30', close: '18:00' },
    tuesday: { isOpen: true, open: '13:30', close: '18:00' },
    wednesday: { isOpen: true, open: '13:30', close: '18:00' },
    thursday: { isOpen: true, open: '13:30', close: '18:00' },
    friday: { isOpen: false, open: '13:30', close: '18:00' },
    saturday: { isOpen: false, open: '13:30', close: '18:00' },
    sunday: { isOpen: false, open: '09:00', close: '18:00' },
  }

  // Jueves 2026-12-31 a las 13:17:25 EC (18:17:25Z), 13 minutos ANTES de su apertura de 13:30
  const at1317Ec = new Date('2026-12-31T18:17:25.442Z')
  const expiryBeforeOpen = calculateManualStatusExpiryEcuador(cinnaSchedule, at1317Ec, 'closed')

  // Debe cubrir TODO el resto del día jueves en Ecuador (2026-12-31T23:59:59.999-05:00 = 2027-01-01T04:59:59.999Z)
  assert.equal(expiryBeforeOpen.toISOString(), '2027-01-01T04:59:59.999Z')
  // A las 13:30 EC (18:30Z) y a las 18:00 EC (23:00Z) el cierre sigue 100% vigente
  assert.ok(new Date('2026-12-31T18:30:00.000Z') < expiryBeforeOpen)
  assert.ok(new Date('2026-12-31T23:00:30.000Z') < expiryBeforeOpen)
  // El día siguiente a las 00:00 EC (05:00Z) ya expiró
  assert.ok(new Date('2027-01-01T05:00:00.000Z') >= expiryBeforeOpen)

  // Durante el horario abierto (15:20 EC) -> también cubre hasta 23:59:59.999-05:00
  const at1520Ec = new Date('2026-12-31T20:20:00.000Z')
  assert.equal(
    calculateManualStatusExpiryEcuador(cinnaSchedule, at1520Ec, 'closed').toISOString(),
    '2027-01-01T04:59:59.999Z'
  )

  // Después del cierre habitual (18:30 EC) -> expira al final de HOY (no bloquea días futuros)
  const at1830Ec = new Date('2026-12-31T23:30:00.000Z')
  assert.equal(
    calculateManualStatusExpiryEcuador(cinnaSchedule, at1830Ec, 'closed').toISOString(),
    '2027-01-01T04:59:59.999Z'
  )
})

test('calculateManualStatusExpiryEcuador: turnos nocturnos y aperturas manuales (mode=open)', () => {
  const nightSchedule = {
    jueves: { isOpen: true, open: '18:00', close: '02:00' },
    viernes: { isOpen: true, open: '18:00', close: '02:00' },
  }

  // Jueves 16:00 EC pide cerrar por hoy (antes del turno nocturno 18:00-02:00) -> expira viernes 02:00:59.999 EC
  const thu1600 = new Date('2026-12-31T21:00:00.000Z')
  assert.equal(
    calculateManualStatusExpiryEcuador(nightSchedule, thu1600, 'closed').toISOString(),
    '2027-01-01T07:00:59.999Z'
  )

  // Viernes 01:15 EC (madrugada del turno de jueves) pide cerrar -> expira viernes 02:00:59.999 EC (no bloquea viernes 18:00)
  const fri0115 = new Date('2027-01-01T06:15:00.000Z')
  assert.equal(
    calculateManualStatusExpiryEcuador(nightSchedule, fri0115, 'closed').toISOString(),
    '2027-01-01T07:00:59.999Z'
  )

  // Apertura manual temprana (12:00 EC con horario 13:30-18:00) -> expira al cierre 18:00:59.999 EC (no a las 13:30)
  const daySchedule = {
    thursday: { isOpen: true, open: '13:30', close: '18:00' },
    sunday: { isOpen: false, open: '09:00', close: '18:00' },
  }
  const thu1200 = new Date('2026-12-31T17:00:00.000Z')
  assert.equal(
    calculateManualStatusExpiryEcuador(daySchedule, thu1200, 'open').toISOString(),
    '2026-12-31T23:00:59.999Z'
  )

  // Apertura manual en día libre (domingo 14:00 EC) -> expira al final del domingo (no queda abierta toda la madrugada)
  const sun1400 = new Date('2027-01-03T19:00:00.000Z')
  assert.equal(
    calculateManualStatusExpiryEcuador(daySchedule, sun1400, 'open').toISOString(),
    '2027-01-04T04:59:59.999Z'
  )
})

test('detectFullDayCloseFromText y nuevas frases de replyClaimsStoreActionExecuted', () => {
  const nowMin = 13 * 60 + 17
  assert.equal(detectFullDayCloseFromText('Cerrar tienda por hoy', nowMin), true)
  assert.equal(detectFullDayCloseFromText('Cerrar tienda\n\nPor hoy', nowMin), true)
  assert.equal(detectFullDayCloseFromText('Hoy no abrimos', nowMin), true)
  assert.equal(detectFullDayCloseFromText('Hoy no vamos a atender', nowMin), true)
  assert.equal(detectFullDayCloseFromText('Ya no estamos atendiendo, cierra la tienda', nowMin), true)

  // No debe marcar como cierre de día completo aperturas tardías, cierres de caja o preguntas
  assert.equal(detectFullDayCloseFromText('La tienda abre a las 14:30', nowMin), false)
  assert.equal(detectFullDayCloseFromText('Mantén cerrada hasta las 14:30', nowMin), false)
  assert.equal(detectFullDayCloseFromText('Cierra la tienda todos los jueves', nowMin), false)
  assert.equal(detectFullDayCloseFromText('Dame el cierre de caja de hoy', nowMin), false)
  assert.equal(detectFullDayCloseFromText('¿Puedes cerrar la tienda?', nowMin), false)
  assert.equal(detectFullDayCloseFromText('No cierres la tienda', nowMin), false)

  assert.equal(replyClaimsStoreActionExecuted('¡Listo! Tu tienda queda cerrada por hoy.'), true)
  assert.equal(replyClaimsStoreActionExecuted('Dejé la tienda cerrada por el día de hoy.'), true)
  assert.equal(replyClaimsStoreActionExecuted('La tienda permanecerá cerrada por hoy.'), true)
})

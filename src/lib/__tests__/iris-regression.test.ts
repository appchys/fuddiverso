import test from 'node:test'
import assert from 'node:assert/strict'
import {
  IRIS_GEMINI_RESPONSE_SCHEMA,
  buildIrisStructuredOutputInstructions,
  parseIrisStructuredJsonOutput,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../iris-structured-output.ts'
import {
  cleanRedundantHoyPhrasing,
  isNoReplySentinel,
  isPassiveAckOrClosingMessage,
  reasoningClaimsOrderConfirmed,
  replyClaimsOrderPlaced,
  sanitizeOutgoingAiReply,
  stripNoReplyTokens,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../iris-text-utils.ts'
import {
  applyPreorderGuards,
  decideDeterministicConfirmation,
  extractPaymentMethodConfirmation,
  extractPlainLocationText,
  hasDescriptiveLocationReference,
  isAffirmativeReply,
  isPreorderReadyForOrder,
  mergePreorderWithExistingSession,
  type PreorderLike,
  replyAsksForCustomerName,
  replyAsksForLocationReference,
  sanitizeVerifiedCustomerName,
  splitTrailingTurn,
  textAsksForConfirmation,
  textAsksForPaymentToConfirm,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../iris-order-decision.ts'
import {
  MessageBatcher,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../message-batcher.ts'
import {
  parseWhatsAppCatalogOrderMessage,
  resolveCatalogProductAndVariant,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../product-smart-match.ts'

test('Fase 1: esquema Gemini incluye action, message y preorder sin enums vacíos', () => {
  assert.equal(IRIS_GEMINI_RESPONSE_SCHEMA.type, 'OBJECT')
  assert.deepEqual(IRIS_GEMINI_RESPONSE_SCHEMA.required, ['action', 'message'])
  assert.deepEqual(IRIS_GEMINI_RESPONSE_SCHEMA.properties.action.enum, ['reply', 'silent', 'handoff'])
  assert.ok(IRIS_GEMINI_RESPONSE_SCHEMA.properties.preorder)
  assert.match(buildIrisStructuredOutputInstructions(), /"action"/)

  // Regresión crítica: Gemini API rechaza con HTTP 400 cualquier enum que contenga "" (cadena vacía).
  const checkEnums = (node: any, path: string) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node.enum)) {
      assert.ok(node.enum.length > 0, `enum vacío en ${path}`)
      for (const val of node.enum) {
        assert.equal(typeof val, 'string', `valor de enum no string en ${path}`)
        assert.ok(val.trim().length > 0, `enum contiene cadena vacía en ${path}`)
      }
    }
    if (node.properties && typeof node.properties === 'object') {
      for (const [k, v] of Object.entries(node.properties)) {
        checkEnums(v, `${path}.${k}`)
      }
    }
    if (node.items) {
      checkEnums(node.items, `${path}[]`)
    }
  }
  checkEnums(IRIS_GEMINI_RESPONSE_SCHEMA, 'root')

  const preorderProps = IRIS_GEMINI_RESPONSE_SCHEMA.properties.preorder.properties
  assert.equal(preorderProps.timingType.nullable, true)
  assert.equal(preorderProps.deliveryType.nullable, true)
  assert.equal(preorderProps.paymentMethod.nullable, true)
  assert.ok(preorderProps.cashAmount)
  assert.ok(preorderProps.transferAmount)
})

test('Fase 1: parser JSON tolera campos nullable en preorder y pagos mixtos numéricos', () => {
  const raw = JSON.stringify({
    action: 'reply',
    message: '¡Hola! ¿Dónde te hacemos la entrega?',
    preorder: {
      hasOrderIntent: true,
      items: [{ productId: 'p1', name: 'Wantancitos BBQ', variantName: '30 wantancitos', quantity: 1 }],
      timingType: null,
      deliveryType: null,
      paymentMethod: 'mixed',
      cashAmount: 5,
      transferAmount: 7.25,
    },
    reasoning: 'Falta dirección',
    clientNote: null,
    locationLabels: null,
    sendPickupPhoto: false,
  })
  const parsed = parseIrisStructuredJsonOutput(raw)
  assert.ok(parsed)
  assert.equal(parsed.action, 'reply')
  assert.equal(parsed.preorder?.timingType, null)
  assert.equal(parsed.preorder?.cashAmount, 5)
  assert.equal(parsed.preorder?.transferAmount, 7.25)
})

test('Regresión John Barres: action="silent" y limpieza de <NO_REPLY/>', () => {
  const raw = JSON.stringify({
    action: 'silent',
    message: '',
    preorder: { hasOrderIntent: true, cancelled: true },
    reasoning: 'El cliente canceló por calamidad y el equipo humano ya cerró la conversación.',
  })
  const parsed = parseIrisStructuredJsonOutput(raw)
  assert.ok(parsed)
  assert.equal(parsed.action, 'silent')
  assert.equal(parsed.message, '')
  assert.equal(parsed.preorder?.cancelled, true)

  assert.equal(isNoReplySentinel('<NO_REPLY/>'), true)
  assert.equal(isNoReplySentinel('[NO_REPLY].'), true)
  assert.equal(sanitizeOutgoingAiReply('<NO_REPLY/>'), null)
  assert.equal(sanitizeOutgoingAiReply('Listo gracias <NO_REPLY/>'), 'Listo gracias')
  assert.equal(stripNoReplyTokens('Hola <NO_REPLY/> mundo'), 'Hola  mundo')
})

test('Regresión Elvis: confirmación determinista sin depender de que el modelo marque customerConfirmed', () => {
  const history = [
    {
      fromMe: true,
      text: 'Perfecto, Elvis. Total $5.25 en efectivo. Entrega: mueblería Jiménez.\n¿Me confirmas para pasar el pedido a cocina? 👨‍🍳🔥',
    },
    { fromMe: false, text: 'Si correcto' },
  ]
  const { customerTailText, lastAssistantText } = splitTrailingTurn(history)
  assert.equal(isAffirmativeReply(customerTailText), true)
  assert.equal(textAsksForConfirmation(lastAssistantText), true)

  const now = Date.now()
  const existingPreorder = {
    items: [{ productId: 'RJdtOLmoYvLORpmzJysL', name: 'Wantancitos BBQ', quantity: 1 }],
    timingType: 'immediate',
    deliveryType: 'delivery',
    customLocationReference: 'Daule, mueblería Jiménez',
    paymentMethod: 'cash',
    updatedAtMillis: now - 30_000,
  }

  const decision = decideDeterministicConfirmation({
    draft: null,
    existing: existingPreorder,
    customerTurnText: customerTailText,
    lastAssistantText,
    replyText: '¡Listo, Elvis! Tu pedido ya pasó a cocina.',
    replyClaimsPlaced: replyClaimsOrderPlaced('¡Listo, Elvis! Tu pedido ya pasó a cocina.'),
    pickupAllowed: true,
    hasActiveOrder: false,
    nowMillis: now,
  })

  assert.equal(decision.confirmed, true)
  assert.equal(decision.source, 'existing')
  assert.equal(decision.reason, 'afirmacion_con_borrador_previo_completo')
})

test('Fase 2: no confirma si el cliente pide cambios o ya hay orden activa', () => {
  const base = {
    draft: {
      items: [{ productId: 'p1', quantity: 1 }],
      timingType: 'immediate',
      deliveryType: 'delivery',
      customLocationReference: 'Casa blanca',
      paymentMethod: 'cash',
    },
    existing: null,
    lastAssistantText: '¿Me confirmas para pasar el pedido a cocina?',
    replyText: 'Perfecto, lo actualizo.',
    replyClaimsPlaced: false,
    pickupAllowed: true,
    hasActiveOrder: false,
    nowMillis: Date.now(),
  }

  assert.equal(
    decideDeterministicConfirmation({ ...base, customerTurnText: 'Sí, pero cambia a transferencia' }).confirmed,
    false
  )
  assert.equal(
    decideDeterministicConfirmation({ ...base, customerTurnText: 'Si correcto', hasActiveOrder: true }).confirmed,
    false
  )
})

test('Fase 3: applyPreorderGuards unifica todas las defensas del borrador', () => {
  const pickupBlocked = applyPreorderGuards({
    preorder: {
      items: [{ productId: 'p1', quantity: 1 }],
      deliveryType: 'pickup',
      customerConfirmed: true,
    },
    replyText: '¿Me confirmas si deseas retirar en tienda?',
    replyClaimsPlaced: false,
    pickupAllowed: false,
    hasActiveOrder: false,
    hasPendingPreorder: true,
    latestCustomerText: 'Quiero retirar',
    sessionIncoming: [{ text: 'Quiero retirar' }],
    hasReceiptNote: false,
    isPassiveAck: isPassiveAckOrClosingMessage,
  })
  assert.equal(pickupBlocked.preorder?.deliveryType, '')
  assert.equal(pickupBlocked.preorder?.customerConfirmed, false)
  assert.equal(pickupBlocked.notes.length, 2)

  const ghostReceipt = applyPreorderGuards({
    preorder: { items: [{ productId: 'p1', quantity: 1 }], deliveryType: 'delivery' },
    replyText: '¡Gracias por el comprobante! Tu pedido ya pasó a cocina.',
    replyClaimsPlaced: true,
    pickupAllowed: true,
    hasActiveOrder: false,
    hasPendingPreorder: false,
    latestCustomerText: '📷 Imagen enviada',
    sessionIncoming: [{ text: '📷 Imagen enviada', mediaType: 'image' }],
    hasReceiptNote: true,
    isPassiveAck: isPassiveAckOrClosingMessage,
  })
  assert.equal(ghostReceipt.preorder, undefined)
  assert.equal(ghostReceipt.blockedReceiptOnlyGhostOrder, true)
})

test('Fase 4: MessageBatcher agrupa ráfagas y fusiona lotes en vuelo (caso Vanesa)', async () => {
  const flushed: Array<{ items: string[]; generation: number; name: string }> = []
  let releaseFirstFlush!: () => void
  let firstFlushStarted = false

  const batcher = new MessageBatcher<string, { name: string }>(
    async (turn) => {
      if (!firstFlushStarted) {
        firstFlushStarted = true
        await new Promise<void>((resolve) => {
          releaseFirstFlush = resolve
        })
      }
      if (batcher.isLatest(turn.key, turn.generation)) {
        flushed.push({ items: turn.items, generation: turn.generation, name: turn.meta.name })
      }
      batcher.markDone(turn.key, turn.generation)
    },
    (prev, next) => ({ name: prev.name || next.name })
  )

  batcher.enqueue('0939216834', 'Confirmado', { name: 'Vanesa Velasco' }, 10)
  batcher.enqueue('0939216834', 'Ya le escribí', { name: '' }, 10)
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(firstFlushStarted, true)

  // Llega el 3er mensaje mientras el primero aún estaba en vuelo
  batcher.enqueue('0939216834', 'Pero no contesta', { name: '' }, 10)
  releaseFirstFlush()
  await new Promise((r) => setTimeout(r, 40))

  assert.equal(flushed.length, 1)
  assert.deepEqual(flushed[0].items, ['Confirmado', 'Ya le escribí', 'Pero no contesta'])
  assert.equal(flushed[0].name, 'Vanesa Velasco')
})

test('Regresión Loida: JSON truncado por MAX_TOKENS recupera el mensaje humano y nunca filtra JSON', () => {
  const truncatedJson = `{
  "action": "reply",
  "message": "Aquí tienes nuestras cuentas para transferir los *$19.25*:\\n\\n*Cuentas de Ahorros*\\nTitular: Pedro Sánchez León\\n• *Banco Pichincha:* 2203257517\\n\\nCuando realices la transferencia nos envías el comprobante 😊",
  "clientNote": null,
  "locationLabels": null,
  "preorder": {
    "cancelled": false,
    "items": [
      {
        "name": "Wantancitos BBQ",
        "quantity": 1
      }
    ],`

  const parsed = parseIrisStructuredJsonOutput(truncatedJson)
  assert.ok(parsed)
  assert.equal(parsed.action, 'reply')
  assert.match(parsed.message, /^Aquí tienes nuestras cuentas para transferir/)
  assert.doesNotMatch(parsed.message, /"action"|"preorder"/)

  const sanitized = sanitizeOutgoingAiReply(truncatedJson)
  assert.ok(sanitized)
  assert.match(sanitized, /^Aquí tienes nuestras cuentas para transferir/)
  assert.doesNotMatch(sanitized, /"action"|"preorder"/)

  // Si un JSON truncado ni siquiera trae "message", debe bloquearse (null) en lugar de enviarse crudo
  assert.equal(sanitizeOutgoingAiReply('{\n  "action": "reply",\n  "preorder": {'), null)
})

test('Compatibilidad legacy: texto plano o etiquetas XML devuelven null en parser JSON', () => {
  assert.equal(parseIrisStructuredJsonOutput('<NO_REPLY/>'), null)
  assert.equal(parseIrisStructuredJsonOutput('[NO_REPLY]'), null)
  assert.equal(parseIrisStructuredJsonOutput('Hola <PREORDER_JSON>{"hasOrderIntent":true}</PREORDER_JSON>'), null)
  assert.equal(parseIrisStructuredJsonOutput(''), null)
})

test('Limpia redundancia de "hoy" en avisos de cierre ("Hoy ya cerramos por hoy")', () => {
  assert.equal(
    cleanRedundantHoyPhrasing(
      'Hoy ya cerramos por hoy, pero te esperamos con gusto desde el sábado a la 1:30 pm para atenderte con tus munchys favoritos.'
    ),
    'Ya cerramos por hoy, pero te esperamos con gusto desde el sábado a la 1:30 pm para atenderte con tus munchys favoritos.'
  )
  assert.equal(
    cleanRedundantHoyPhrasing('¡Hola! Hoy, ya cerramos por hoy. Volvemos mañana a la 1:30 pm.'),
    '¡Hola! Ya cerramos por hoy. Volvemos mañana a la 1:30 pm.'
  )
  assert.equal(
    cleanRedundantHoyPhrasing('Hola, hoy ya cerramos por hoy, pero te esperamos el sábado.'),
    'Hola, ya cerramos por hoy, pero te esperamos el sábado.'
  )
  assert.equal(
    cleanRedundantHoyPhrasing('Por hoy ya cerramos por hoy, te esperamos mañana.'),
    'Ya cerramos por hoy, te esperamos mañana.'
  )
  assert.equal(
    cleanRedundantHoyPhrasing('Hoy no estamos atendiendo por hoy, volvemos el sábado.'),
    'Hoy no estamos atendiendo, volvemos el sábado.'
  )
  // Sin redundancia debe permanecer intacto
  assert.equal(
    sanitizeOutgoingAiReply('Ya cerramos por hoy, te esperamos desde el sábado a la 1:30 pm.'),
    'Ya cerramos por hoy, te esperamos desde el sábado a la 1:30 pm.'
  )
  // También se limpia automáticamente en sanitizeOutgoingAiReply
  assert.equal(
    sanitizeOutgoingAiReply('Hoy ya cerramos por hoy, pero te esperamos el sábado.'),
    'Ya cerramos por hoy, pero te esperamos el sábado.'
  )
})

test('Regresión Ámbar Arteaga: detecta "pedido confirmado", razonamiento de confirmación y pago "Efectivo"', () => {
  // 1) replyClaimsOrderPlaced debe detectar confirmaciones directas sin verbo copulativo
  assert.equal(
    replyClaimsOrderPlaced('Perfecto, pedido confirmado. Te lo enviamos de inmediato. ¡Gracias!'),
    true
  )
  assert.equal(replyClaimsOrderPlaced('¡Orden confirmada! Ya estamos preparando tu pedido.'), true)
  assert.equal(replyClaimsOrderPlaced('Tu pedido registrado, te lo mandamos enseguida.'), true)
  // No debe disparar falsos positivos en preguntas, negaciones o condicionales
  assert.equal(replyClaimsOrderPlaced('¿Pedido confirmado?'), false)
  assert.equal(replyClaimsOrderPlaced('Tu pedido aún no está confirmado.'), false)
  assert.equal(replyClaimsOrderPlaced('Para dejar tu pedido confirmado, indícame el pago.'), false)
  assert.equal(replyClaimsOrderPlaced('Apenas confirmes te lo enviamos de inmediato.'), false)

  // 2) reasoningClaimsOrderConfirmed detecta cuando el razonamiento afirma haber confirmado
  assert.equal(
    reasoningClaimsOrderConfirmed(
      'El cliente confirmó el método de pago en efectivo tras ver el resumen, por lo que marcamos el pedido como confirmado.'
    ),
    true
  )
  assert.equal(
    reasoningClaimsOrderConfirmed(
      'Se muestra el resumen final y el total con envío para pedir la confirmación antes de pasar a cocina.'
    ),
    false
  )
  assert.equal(
    reasoningClaimsOrderConfirmed('Falta confirmar si desea efectivo o transferencia.'),
    false
  )

  // 3) Confirmación determinista cuando el cliente responde "Efectivo" tras resumen + pregunta de pago para pasar a cocina
  const lastAssistantText =
    'Perfecto, el valor de envío es de $1,25.\n\nTu pedido:\n• 20 wantancitos: $4,00\n• Envío: $1,25\n\nTotal a cancelar: $5,25\n\n¿Deseas pagar en efectivo o por transferencia para pasarlo a cocina?'
  assert.equal(textAsksForPaymentToConfirm(lastAssistantText), true)
  assert.equal(extractPaymentMethodConfirmation('Efectivo'), 'cash')
  assert.equal(extractPaymentMethodConfirmation('En efectivo por favor'), 'cash')
  assert.equal(extractPaymentMethodConfirmation('Transferencia'), 'transfer')
  assert.equal(extractPaymentMethodConfirmation('¿Aceptan efectivo?'), null)

  const now = Date.now()
  const existingPreorderWithoutPayment = {
    items: [{ productId: 'RJdtOLmoYvLORpmzJysL', name: 'Wantancitos BBQ', quantity: 1 }],
    timingType: 'immediate',
    deliveryType: 'delivery',
    selectedLocationId: 'bc660702',
    paymentMethod: '',
    updatedAtMillis: now - 30_000,
  }

  const cashDecision = decideDeterministicConfirmation({
    draft: null,
    existing: existingPreorderWithoutPayment,
    customerTurnText: 'Efectivo',
    lastAssistantText,
    replyText: 'Perfecto, pedido confirmado. Te lo enviamos de inmediato. ¡Gracias!',
    replyClaimsPlaced: replyClaimsOrderPlaced(
      'Perfecto, pedido confirmado. Te lo enviamos de inmediato. ¡Gracias!'
    ),
    pickupAllowed: true,
    hasActiveOrder: false,
    nowMillis: now,
  })
  assert.equal(cashDecision.confirmed, true)
  assert.equal(cashDecision.source, 'existing')
  assert.equal(cashDecision.preorder?.paymentMethod, 'cash')
  assert.equal(cashDecision.reason, 'pago_efectivo_con_borrador_previo_completo')

  // Transferencia NO debe auto-confirmarse determinísticamente (requiere enviar cuentas / comprobante)
  const transferDecision = decideDeterministicConfirmation({
    draft: null,
    existing: existingPreorderWithoutPayment,
    customerTurnText: 'Transferencia',
    lastAssistantText,
    replyText: 'Aquí tienes nuestras cuentas para transferir...',
    replyClaimsPlaced: false,
    pickupAllowed: true,
    hasActiveOrder: false,
    nowMillis: now,
  })
  assert.equal(transferDecision.confirmed, false)
})

test('Regresión Valentina (+593 95 929 0786): "Si lo deseo", preservación de items y exigencia de nombre + referencia real', () => {
  assert.equal(isAffirmativeReply('Si lo deseo'), true)
  assert.equal(isAffirmativeReply('Oki, está bien'), true)
  assert.equal(isAffirmativeReply('De una, sí'), true)

  const now = Date.now()
  const existingPreorder: PreorderLike = {
    items: [{ productId: 'RJdtOLmoYvLORpmzJysL', name: 'Wantancitos BBQ - 20 wantancitos', quantity: 1 }],
    timingType: 'immediate',
    deliveryType: 'delivery',
    customLocationInput: 'https://www.google.com/maps?q=-1.870821475982666,-79.98467254638672',
    customLocationReference: 'Belén',
    paymentMethod: 'cash',
    updatedAtMillis: now - 15_000,
  }

  // En el turno de confirmación el modelo devolvió items=[] pero customerConfirmed=true:
  // mergePreorderWithExistingSession debe conservar los 20 wantancitos del borrador previo.
  const merged = mergePreorderWithExistingSession<PreorderLike>({
    draft: {
      items: [],
      deliveryType: 'delivery',
      customLocationInput: 'https://www.google.com/maps?q=-1.870821475982666,-79.98467254638672',
      paymentMethod: 'cash',
      customerConfirmed: true,
    },
    existing: existingPreorder,
    sessionGpsLatLong: '-1.870821475982666,-79.98467254638672',
    hasActiveOrder: false,
    nowMillis: now,
  })
  assert.ok(merged)
  assert.equal(merged.items?.length, 1)
  assert.equal(merged.customLocationReference, 'Belén')

  const zoneNames = ['Belén - Yolita - Álamos', 'Daule cabecera cantonal']
  // "Belén" solo es el nombre del sector/zona, NO una referencia descriptiva de domicilio
  assert.equal(
    hasDescriptiveLocationReference({
      customLocationInput: merged.customLocationInput,
      customLocationReference: merged.customLocationReference,
      zoneNames,
    }),
    false
  )

  // Además, como es cliente nueva sin nombre real, NO está lista para crear orden ni confirmar determinísticamente
  assert.equal(
    isPreorderReadyForOrder(merged, {
      pickupAllowed: false,
      requiresCustomerName: true,
      zoneNames,
    }),
    false
  )
  const blockedDecision = decideDeterministicConfirmation({
    draft: merged,
    existing: existingPreorder,
    customerTurnText: 'Si lo deseo',
    lastAssistantText: '¿Me confirmas tu pedido para pasarlo a cocina de inmediato?',
    replyText: '¡Listo! Tu pedido ya pasó a cocina.',
    replyClaimsPlaced: true,
    pickupAllowed: false,
    requiresCustomerName: true,
    zoneNames,
    hasActiveOrder: false,
    nowMillis: now,
  })
  assert.equal(blockedDecision.confirmed, false)
  assert.equal(blockedDecision.reason, 'falta_nombre_cliente')

  // Cuando Valentina da su nombre real y la referencia detallada de cómo llegar:
  const verifiedName = sanitizeVerifiedCustomerName('Valentina Briones', {
    chatCustomerTexts: ['Hola buenas tardes', 'Wantancitos', '20 unidades', 'Belén', 'Valentina Briones'],
    unverifiedProfileName: '🥰✨.',
  })
  assert.equal(verifiedName, 'Valentina Briones')
  assert.equal(
    hasDescriptiveLocationReference({
      customLocationInput: merged.customLocationInput,
      customLocationReference:
        'Belén - venga por la entrada de la San Francisco en la tercera cuadra vira a la derecha',
      zoneNames,
    }),
    true
  )
})

test('Regresión Junior (+593 99 078 6678) y Alex: bloqueo de nick de WhatsApp y solo GPS sin referencia', () => {
  // 1) Nicks con emojis o abreviaturas ("🥰✨.", "❤️‍🩹🧠", "Jr") nunca se aceptan como nombre real
  assert.equal(sanitizeVerifiedCustomerName('🥰✨.'), undefined)
  assert.equal(sanitizeVerifiedCustomerName('❤️‍🩹🧠'), undefined)
  assert.equal(sanitizeVerifiedCustomerName('Jr', { chatCustomerTexts: ['Efectivo', 'Listo'] }), undefined)

  // 2) Incluso si el nick de WhatsApp parece un nombre real ("Alex Jiménez"), si el cliente NUNCA lo escribió
  //    en sus mensajes del chat, se rechaza para obligar a pedirle su nombre real.
  assert.equal(
    sanitizeVerifiedCustomerName('Alex Jiménez', {
      chatCustomerTexts: ['Buenas tardes', '30 wantancitos', 'Edificio blanco', 'Efectivo cancelo'],
      unverifiedProfileName: 'Alex Jiménez',
    }),
    undefined
  )

  // 3) Cuando Junior realmente escribe su nombre ("Junior criollo"), se valida y normaliza capitalización
  assert.equal(
    sanitizeVerifiedCustomerName('Junior criollo', {
      chatCustomerTexts: ['Efectivo', 'Junior criollo', 'acá por el canchon del juan Bautista'],
      unverifiedProfileName: 'Jr',
    }),
    'Junior Criollo'
  )

  // 4) Un mensaje crudo de pin GPS de WhatsApp sin referencia NO cuenta como referencia descriptiva
  const rawWaPin = '📍 Ubicación enviada: https://www.google.com/maps?q=-1.8689823,-79.9793405'
  assert.equal(extractPlainLocationText(rawWaPin), '')
  assert.equal(
    hasDescriptiveLocationReference({
      customLocationInput: rawWaPin,
      customLocationReference: '',
      zoneNames: ['Daule cabecera cantonal'],
    }),
    false
  )

  // 5) Al enviar después texto de referencia ("Por el canchón, calle Bolívar"), mergePreorder conserva TANTO el link GPS COMO la referencia
  const mergedJunior = mergePreorderWithExistingSession<PreorderLike>({
    draft: {
      items: [{ productId: 'RJdtOLmoYvLORpmzJysL', quantity: 1 }],
      timingType: 'immediate',
      deliveryType: 'delivery',
      customLocationInput: 'Por el canchón del Juan Bautista, calle Bolívar',
      paymentMethod: 'cash',
    },
    existing: {
      items: [{ productId: 'RJdtOLmoYvLORpmzJysL', quantity: 1 }],
      timingType: 'immediate',
      deliveryType: 'delivery',
      customLocationInput: 'https://www.google.com/maps?q=-1.8689823,-79.9793405',
      paymentMethod: 'cash',
      updatedAtMillis: Date.now() - 20_000,
    },
    sessionGpsLatLong: '-1.8689823,-79.9793405',
    hasActiveOrder: false,
    nowMillis: Date.now(),
  })
  assert.ok(mergedJunior)
  assert.equal(mergedJunior.customLocationInput, 'https://www.google.com/maps?q=-1.8689823,-79.9793405')
  assert.match(String(mergedJunior.customLocationReference), /canchon|canchón/i)
  assert.equal(
    hasDescriptiveLocationReference({
      customLocationInput: mergedJunior.customLocationInput,
      customLocationReference: mergedJunior.customLocationReference,
      zoneNames: ['Daule cabecera cantonal'],
    }),
    true
  )

  // Excepciones de lugares públicos auto-suficientes siguen funcionando sin GPS extra
  assert.equal(hasDescriptiveLocationReference({ customLocationReference: 'Estadio Los Daulis' }), true)
  assert.equal(hasDescriptiveLocationReference({ customLocationReference: 'Municipio' }), true)

  // Detectores de solicitud de nombre y referencia en respuestas del asistente
  assert.equal(replyAsksForCustomerName('¿Me ayudas con tu nombre para registrar tu pedido?'), true)
  assert.equal(replyAsksForCustomerName('¿A nombre de quién registramos la orden?'), true)
  assert.equal(replyAsksForCustomerName('¿Cómo deseas cancelar?'), false)
  assert.equal(
    replyAsksForLocationReference('¿Me compartes una referencia de tu domicilio (color de casa)?'),
    true
  )
  assert.equal(replyAsksForLocationReference('El valor de envío es de $1,25.'), false)
})

test('Optimización catálogo: resolveCatalogProductAndVariant tolera typos/fonética y respeta seguridad numérica', () => {
  const catalog = [
    {
      id: 'prod_wantan',
      name: 'Wantancitos BBQ',
      price: 4,
      variants: [
        { name: '15 wantancitos', price: 3.25 },
        { name: '20 wantancitos', price: 4.0 },
        { name: '30 wantancitos', price: 5.5 },
      ],
    },
    {
      id: 'prod_mini',
      name: 'Mini Wantanes',
      price: 2.5,
      variants: [
        { name: '5 unidades', price: 1.5 },
        { name: '12 unidades', price: 2.5 },
      ],
    },
  ]

  // Typo/fonética: "20 wantanes" debe resolver a Wantancitos BBQ - 20 wantancitos
  const m20 = resolveCatalogProductAndVariant(catalog, { name: '20 wantanes' })
  assert.ok(m20.product)
  assert.equal(m20.product.id, 'prod_wantan')
  assert.equal(m20.variant?.name, '20 wantancitos')
  assert.equal(m20.variant?.price, 4.0)

  // Typo "mini wantanws 12" debe resolver a Mini Wantanes - 12 unidades
  const mMini12 = resolveCatalogProductAndVariant(catalog, { name: 'mini wantanws 12' })
  assert.ok(mMini12.product)
  assert.equal(mMini12.product.id, 'prod_mini')
  assert.equal(mMini12.variant?.name, '12 unidades')

  // Seguridad numérica: "5 mini wantanes" NO debe confundirse con "15 wantancitos"
  const mMini5 = resolveCatalogProductAndVariant(catalog, { name: '5 mini wantanes' })
  assert.ok(mMini5.product)
  assert.equal(mMini5.product.id, 'prod_mini')
  assert.equal(mMini5.variant?.name, '5 unidades')

  // Desambiguación por precio unitario (carrito nativo de WhatsApp)
  const mByPrice = resolveCatalogProductAndVariant(catalog, {
    name: 'Wantancitos BBQ',
    unitPriceHint: 5.5,
  })
  assert.ok(mByPrice.product)
  assert.equal(mByPrice.product.id, 'prod_wantan')
  assert.equal(mByPrice.variant?.name, '30 wantancitos')
})

test('Optimización carrito nativo WhatsApp: parseWhatsAppCatalogOrderMessage y pre-siembra en mergePreorder', () => {
  const waMsg = [
    '🛒 Pedido del catálogo de WhatsApp',
    '• 2x Wantancitos BBQ - 20 wantancitos ($4.00 c/u)',
    '• 1x Salsa BBQ extra ($0.50)',
    'Total: $8.50',
  ].join('\n')

  const parsed = parseWhatsAppCatalogOrderMessage(waMsg)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].quantity, 2)
  assert.equal(parsed[0].rawName, 'Wantancitos BBQ - 20 wantancitos')
  assert.equal(parsed[0].unitPrice, 4.0)
  assert.equal(parsed[1].quantity, 1)
  assert.equal(parsed[1].unitPrice, 0.5)

  // Si el modelo devuelve preorder=undefined en turno 1, seededItems preserva el carrito
  const seeded = mergePreorderWithExistingSession<PreorderLike>({
    draft: undefined,
    existing: null,
    seededItems: [{ productId: 'prod_wantan', name: 'Wantancitos BBQ - 20 wantancitos', quantity: 2 }],
    preserveExistingOnUndefined: true,
    hasActiveOrder: false,
    nowMillis: Date.now(),
  })
  assert.ok(seeded)
  assert.equal(seeded.items?.length, 1)
  assert.equal((seeded.items?.[0] as any)?.productId, 'prod_wantan')

  // Si ya existe borrador reciente y el modelo devuelve preorder=undefined, preserveExistingOnUndefined lo conserva
  const existing = {
    items: [{ productId: 'prod_wantan', name: 'Wantancitos BBQ - 20 wantancitos', quantity: 1 }],
    timingType: 'immediate',
    deliveryType: 'delivery',
    customLocationReference: 'Casa verde frente al parque',
    paymentMethod: 'cash',
    updatedAtMillis: Date.now() - 10_000,
  }
  const preserved = mergePreorderWithExistingSession<PreorderLike>({
    draft: undefined,
    existing,
    preserveExistingOnUndefined: true,
    hasActiveOrder: false,
    nowMillis: Date.now(),
  })
  assert.ok(preserved)
  assert.equal(preserved.items?.length, 1)
  assert.equal(preserved.customLocationReference, 'Casa verde frente al parque')
})

test('Optimización confirmación determinista: timingType vacío con tienda abierta y comprobante válido', () => {
  const now = Date.now()
  // Caso Jessica/Diana/Elisa: flash-lite dejó timingType="" en pedido inmediato con tienda abierta
  const draftWithoutTiming: PreorderLike = {
    items: [{ productId: 'prod_wantan', quantity: 1 }],
    timingType: '',
    deliveryType: 'delivery',
    selectedLocationId: 'loc_123',
    paymentMethod: 'cash',
  }
  assert.equal(
    isPreorderReadyForOrder(draftWithoutTiming, {
      pickupAllowed: true,
      storeIsOpenNow: true,
      savedLocationHasReference: true,
    }),
    true
  )
  assert.equal(
    isPreorderReadyForOrder(draftWithoutTiming, {
      pickupAllowed: true,
      storeIsOpenNow: false,
      savedLocationHasReference: true,
    }),
    false
  )

  // Confirmación determinista por comprobante de transferencia válido que cubre el total
  const transferDraft: PreorderLike = {
    items: [{ productId: 'prod_wantan', quantity: 1 }],
    timingType: '',
    deliveryType: 'delivery',
    customLocationReference: 'Calle Bolívar y Sucre, casa crema',
    paymentMethod: 'transfer',
    updatedAtMillis: now - 15_000,
  }
  const receiptConfirmed = decideDeterministicConfirmation({
    draft: transferDraft,
    existing: null,
    customerTurnText: '📷 Imagen enviada',
    lastAssistantText: 'Aquí tienes nuestras cuentas para transferir $5.25',
    replyText: '¡Recibí tu comprobante! Tu pedido ya pasó a cocina.',
    replyClaimsPlaced: true,
    pickupAllowed: true,
    storeIsOpenNow: true,
    hasValidReceiptCoveringTotal: true,
    detectedReceiptBank: 'Banco Pichincha',
    requiresCustomerName: false,
    savedLocationHasReference: true,
    hasActiveOrder: false,
    nowMillis: now,
  })
  assert.equal(receiptConfirmed.confirmed, true)
  assert.equal(receiptConfirmed.preorder?.timingType, 'immediate')
  assert.equal(receiptConfirmed.preorder?.paymentMethod, 'transfer')
  assert.equal(receiptConfirmed.preorder?.selectedBank, 'Banco Pichincha')

  // Si falta el nombre real del cliente nuevo, NI SIQUIERA un comprobante válido debe auto-confirmar
  const receiptBlockedByName = decideDeterministicConfirmation({
    draft: transferDraft,
    existing: null,
    customerTurnText: '📷 Imagen enviada',
    lastAssistantText: 'Aquí tienes nuestras cuentas para transferir $5.25',
    replyText: '¡Recibí tu comprobante! Antes de pasarlo a cocina, ¿me ayudas con tu nombre?',
    replyClaimsPlaced: false,
    pickupAllowed: true,
    storeIsOpenNow: true,
    hasValidReceiptCoveringTotal: true,
    detectedReceiptBank: 'Banco Pichincha',
    requiresCustomerName: true,
    savedLocationHasReference: true,
    hasActiveOrder: false,
    nowMillis: now,
  })
  assert.equal(receiptBlockedByName.confirmed, false)
})

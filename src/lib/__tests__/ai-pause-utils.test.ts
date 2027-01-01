import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyOutgoingMessageAuthor,
  evaluateChatAiPause,
  findActiveHumanReplyInHistory,
  isHumanOutgoingMessage,
  // @ts-expect-error Node --experimental-strip-types requiere extensión explícita .ts
} from '../ai-pause-utils.ts'

test('findActiveHumanReplyInHistory: pausa de 3 minutos vigente a los 2m59s y liberada a los 3m01s', () => {
  const base = 1_700_000_000_000
  const history = [
    { id: 'in_1', fromMe: false, text: 'Hola', timestampMillis: base - 10_000 },
    { id: 'wa_1', fromMe: true, source: 'whatsapp', text: 'Hola, ya te atiendo', timestampMillis: base },
    { id: 'in_2', fromMe: false, text: 'Gracias', timestampMillis: base + 60_000 },
  ]

  const at2m59s = findActiveHumanReplyInHistory({
    chatHistory: history,
    pauseOnHumanReplyMinutes: 3,
    nowMillis: base + (2 * 60 + 59) * 1000,
  })
  assert.deepEqual(at2m59s, { id: 'wa_1', source: 'whatsapp', timestampMillis: base })

  const at3m01s = findActiveHumanReplyInHistory({
    chatHistory: history,
    pauseOnHumanReplyMinutes: 3,
    nowMillis: base + (3 * 60 + 1) * 1000,
  })
  assert.equal(at3m01s, null)
})

test('findActiveHumanReplyInHistory: ignora mensajes de ai_agent, auto_reply y store_order_', () => {
  const base = 1_700_000_000_000
  const history = [
    { id: 'ai_123', fromMe: true, source: 'ai_agent', text: 'Soy Iris', timestampMillis: base },
    { id: 'auto_456', fromMe: true, source: 'auto_reply', text: 'Bienvenida', timestampMillis: base + 1000 },
    { id: 'store_order_789', fromMe: true, source: 'baileys', text: 'Pedido nuevo', timestampMillis: base + 2000 },
    { id: 'in_1', fromMe: false, text: 'Hola', timestampMillis: base + 3000 },
  ]

  assert.equal(
    findActiveHumanReplyInHistory({
      chatHistory: history,
      pauseOnHumanReplyMinutes: 30,
      nowMillis: base + 10_000,
    }),
    null
  )
})

test('findActiveHumanReplyInHistory: respeta aiResumedAtMillis posterior al mensaje humano', () => {
  const base = 1_700_000_000_000
  const history = [
    { id: 'wa_1', fromMe: true, source: 'whatsapp', text: 'Listo', timestampMillis: base },
  ]

  // Reanudado manualmente después del mensaje humano -> no pausa
  assert.equal(
    findActiveHumanReplyInHistory({
      chatHistory: history,
      pauseOnHumanReplyMinutes: 30,
      aiResumedAtMillis: base + 1000,
      nowMillis: base + 60_000,
    }),
    null
  )

  // Mensaje humano posterior a la última reanudación -> sí pausa
  assert.deepEqual(
    findActiveHumanReplyInHistory({
      chatHistory: history,
      pauseOnHumanReplyMinutes: 30,
      aiResumedAtMillis: base - 1000,
      nowMillis: base + 60_000,
    }),
    { id: 'wa_1', source: 'whatsapp', timestampMillis: base }
  )
})

test('evaluateChatAiPause: pausa temporal de 3 min, pausa indefinida y etiquetas ignoradas', () => {
  const base = 1_700_000_000_000
  const until3m = base + 3 * 60_000

  // Vigente
  const active = evaluateChatAiPause({
    aiPaused: true,
    aiPausedUntilMillis: until3m,
    nowMillis: base + 2 * 60_000,
  })
  assert.equal(active.isPaused, true)
  assert.equal(active.pausedByFlag, true)
  assert.equal(active.pausedByLabel, false)

  // Expirada
  const expired = evaluateChatAiPause({
    aiPaused: true,
    aiPausedUntilMillis: until3m,
    nowMillis: base + 3 * 60_000 + 1,
  })
  assert.equal(expired.isPaused, false)
  assert.equal(expired.pausedByFlag, false)

  // Indefinida
  const indefinite = evaluateChatAiPause({
    aiPaused: true,
    aiPausedUntilMillis: null,
    nowMillis: base + 24 * 60 * 60_000,
  })
  assert.equal(indefinite.isPaused, true)
  assert.equal(indefinite.pausedByFlag, true)

  // Etiqueta ignorada Personal / Proveedor
  const byPersonal = evaluateChatAiPause({
    labels: ['Cliente', 'Personal'],
    aiPaused: false,
  })
  assert.equal(byPersonal.isPaused, true)
  assert.equal(byPersonal.pausedByLabel, true)
  assert.equal(byPersonal.matchedPauseLabel, 'Personal')

  const byProveedor = evaluateChatAiPause({
    labels: ['Proveedor'],
    ignoredLabels: ['Proveedor', 'Delivery'],
    aiPaused: false,
  })
  assert.equal(byProveedor.isPaused, true)
  assert.equal(byProveedor.pausedByLabel, true)
  assert.equal(byProveedor.matchedPauseLabel, 'Proveedor')
})

test('classifyOutgoingMessageAuthor e isHumanOutgoingMessage distinguen humano vs IA vs sistema', () => {
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'ai_1', source: 'ai_agent' }), 'ai_agent')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'ai_admin_123', source: 'ai_agent' }), 'ai_agent')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'ai_2' }), 'ai_agent')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'auto_1', source: 'auto_reply' }), 'auto_system')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'store_order_99', source: 'baileys' }), 'auto_system')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'admin_opening_check_1', source: 'baileys' }), 'auto_system')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'sched_abc', source: 'baileys' }), 'auto_system')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: '3EB0ABC', source: 'whatsapp' }), 'human')
  assert.equal(classifyOutgoingMessageAuthor({ fromMe: true, id: 'web_123', source: 'web' }), 'human')

  assert.equal(isHumanOutgoingMessage({ fromMe: false, id: 'in_1', source: 'whatsapp' }), false)
  assert.equal(isHumanOutgoingMessage({ fromMe: true, id: 'ai_1', source: 'ai_agent' }), false)
  assert.equal(isHumanOutgoingMessage({ fromMe: true, id: 'ai_admin_123', source: 'ai_agent' }), false)
  assert.equal(isHumanOutgoingMessage({ fromMe: true, id: 'store_order_99', source: 'baileys' }), false)
  assert.equal(isHumanOutgoingMessage({ fromMe: true, id: 'admin_opening_check_1', source: 'baileys' }), false)
  assert.equal(isHumanOutgoingMessage({ fromMe: true, id: '3EB0ABC', source: 'whatsapp' }), true)
})

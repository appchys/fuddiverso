import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getEffectiveScheduleForDate,
  isSpecificTimeOpen,
  pruneExpiredSpecialDays,
} from '@/lib/store-utils'
import type { Business } from '@/types'

const baseSchedule: Business['schedule'] = {
  monday: { isOpen: true, open: '13:30', close: '18:00' },
  tuesday: { isOpen: true, open: '13:30', close: '18:00' },
  wednesday: { isOpen: true, open: '13:30', close: '18:00' },
  thursday: { isOpen: true, open: '13:30', close: '18:00' },
  friday: { isOpen: true, open: '13:30', close: '18:00' },
  saturday: { isOpen: false, open: '13:30', close: '18:00' },
  sunday: { isOpen: false, open: '09:00', close: '18:00' },
}

test('specialDays: un día cerrado (ej. 1 de enero) prevalece sobre el horario semanal habitual', () => {
  const biz = {
    schedule: baseSchedule,
    specialDays: {
      '2027-01-01': { isOpen: false, reason: 'Feriado de Año Nuevo' },
    },
  } as unknown as Business

  // Viernes 2027-01-01 normalmente abre 13:30-18:00, pero el registro especial lo cierra todo el día
  const eff = getEffectiveScheduleForDate(biz, '2027-01-01')
  assert.equal(eff?.isOpen, false)
  assert.equal(eff?.isSpecialDay, true)
  assert.equal(eff?.reason, 'Feriado de Año Nuevo')
  assert.equal(isSpecificTimeOpen(biz, '2027-01-01', '15:00'), false)

  // El siguiente viernes 2027-01-08 sigue abriendo normalmente según su horario semanal
  const nextFri = getEffectiveScheduleForDate(biz, '2027-01-08')
  assert.equal(nextFri?.isOpen, true)
  assert.equal(nextFri?.isSpecialDay, false)
  assert.equal(isSpecificTimeOpen(biz, '2027-01-08', '15:00'), true)
})

test('specialDays: un día libre abierto especialmente usa horario personalizado o hereda el habitual', () => {
  const biz = {
    schedule: baseSchedule,
    specialDays: {
      // Sábado normalmente cerrado -> abierto con horario personalizado
      '2027-01-02': { isOpen: true, open: '10:00', close: '16:00', reason: 'Atención especial' },
      // Domingo normalmente cerrado -> abierto sin horas explícitas -> hereda horas habituales
      '2027-01-03': { isOpen: true },
    },
  } as unknown as Business

  const sat = getEffectiveScheduleForDate(biz, '2027-01-02')
  assert.equal(sat?.isOpen, true)
  assert.equal(sat?.open, '10:00')
  assert.equal(sat?.close, '16:00')
  assert.equal(isSpecificTimeOpen(biz, '2027-01-02', '11:30'), true)
  assert.equal(isSpecificTimeOpen(biz, '2027-01-02', '17:00'), false)

  const sun = getEffectiveScheduleForDate(biz, '2027-01-03')
  assert.equal(sun?.isOpen, true)
  assert.equal(sun?.open, '09:00')
  assert.equal(sun?.close, '18:00')
  assert.equal(isSpecificTimeOpen(biz, '2027-01-03', '14:00'), true)
})

test('pruneExpiredSpecialDays elimina automáticamente fechas pasadas y conserva hoy y futuras', () => {
  const cleaned = pruneExpiredSpecialDays(
    {
      '2026-12-30': { isOpen: false, reason: 'Pasado' },
      '2026-12-31': { isOpen: false, reason: 'Hoy' },
      '2027-01-01': { isOpen: false, reason: 'Feriado' },
    },
    '2026-12-31'
  )

  assert.deepEqual(Object.keys(cleaned).sort(), ['2026-12-31', '2027-01-01'])
  assert.equal(cleaned['2026-12-30'], undefined)
})

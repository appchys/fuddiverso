import { Business } from '@/types'

export const DEFAULT_BANK_OPTIONS = [
  'Banco Pichincha',
  'Banco Guayaquil',
  'Banco del Pacífico',
  'Produbanco',
  'Deuna!',
] as const

const BANK_CANONICAL_NAMES: Record<string, string> = {
  'pichincha': 'Banco Pichincha',
  'banco pichincha': 'Banco Pichincha',
  'banco del pichincha': 'Banco Pichincha',
  'mi vecino': 'Banco Pichincha',
  'pichincha mi vecino': 'Banco Pichincha',
  'guayaquil': 'Banco Guayaquil',
  'banco guayaquil': 'Banco Guayaquil',
  'banco de guayaquil': 'Banco Guayaquil',
  'banco del barrio': 'Banco Guayaquil',
  'pacifico': 'Banco del Pacífico',
  'banco pacifico': 'Banco del Pacífico',
  'banco del pacifico': 'Banco del Pacífico',
  'bdp': 'Banco del Pacífico',
  'produbanco': 'Produbanco',
  'banco produbanco': 'Produbanco',
  'bolivariano': 'Banco Bolivariano',
  'banco bolivariano': 'Banco Bolivariano',
  'internacional': 'Banco Internacional',
  'banco internacional': 'Banco Internacional',
  'austro': 'Banco del Austro',
  'banco austro': 'Banco del Austro',
  'banco del austro': 'Banco del Austro',
  'deuna': 'Deuna!',
  'deuna!': 'Deuna!',
  'de una': 'Deuna!',
  'de una!': 'Deuna!',
  'jep': 'Cooperativa JEP',
  'cooperativa jep': 'Cooperativa JEP',
  'coop jep': 'Cooperativa JEP',
  'machala': 'Banco de Machala',
  'banco machala': 'Banco de Machala',
  'banco de machala': 'Banco de Machala',
  'solidario': 'Banco Solidario',
  'banco solidario': 'Banco Solidario',
  'ruminahui': 'Banco General Rumiñahui',
  'banco ruminahui': 'Banco General Rumiñahui',
  'banco general ruminahui': 'Banco General Rumiñahui',
  'bgr': 'Banco General Rumiñahui',
  'loja': 'Banco de Loja',
  'banco loja': 'Banco de Loja',
  'banco de loja': 'Banco de Loja',
}

const cleanBankKey = (str: string): string =>
  str
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

export const normalizeBankName = (raw?: string | null): string => {
  if (!raw) return ''
  const trimmed = String(raw).trim()
  if (!trimmed) return ''
  const key = cleanBankKey(trimmed)
  return BANK_CANONICAL_NAMES[key] || trimmed
}

export const getBankSelectOptions = (
  business?: Pick<Business, 'bankAccountMode' | 'bankAccounts' | 'bankAccount'> | null,
  currentBank?: string | null
): string[] => {
  const seen = new Set<string>()
  const options: string[] = []

  const addOption = (name?: string | null) => {
    const normalized = normalizeBankName(name)
    if (!normalized) return
    const key = cleanBankKey(normalized)
    if (!seen.has(key)) {
      seen.add(key)
      options.push(normalized)
    }
  }

  if (business?.bankAccountMode === 'custom') {
    if (Array.isArray(business.bankAccounts)) {
      business.bankAccounts.forEach(acc => addOption(acc?.bankName))
    }
    if (business.bankAccount?.bankName) {
      addOption(business.bankAccount.bankName)
    }
  }

  DEFAULT_BANK_OPTIONS.forEach(addOption)

  if (currentBank) {
    addOption(currentBank)
  }

  return options
}

export interface ResolvedBankAccount {
  bankName: string
  accountType: string
  accountNumber: string
  accountHolder: string
  idNumber: string
  email?: string
}

/**
 * Resuelve la cuenta bancaria del negocio que coincide con el banco seleccionado o
 * los últimos dígitos de la cuenta destino (siguiendo la misma convención de CheckoutContent y ManualOrderSidebar).
 */
export const resolveMatchingBankAccount = (
  business?: Pick<Business, 'bankAccountMode' | 'bankAccounts' | 'bankAccount'> | Record<string, any> | null,
  bankName?: string | null,
  destinationAccount?: string | null
): ResolvedBankAccount | undefined => {
  const normalizedBank = normalizeBankName(bankName)
  const destDigits = String(destinationAccount || '').replace(/\D/g, '')

  const candidates: any[] = []
  if (Array.isArray(business?.bankAccounts)) {
    candidates.push(...business.bankAccounts)
  }
  if (business?.bankAccount && typeof business.bankAccount === 'object') {
    candidates.push(business.bankAccount)
  }

  if (candidates.length === 0) return undefined

  const formatAccount = (acc: any): ResolvedBankAccount => ({
    bankName: normalizeBankName(acc.bankName) || String(acc.bankName || '').trim(),
    accountType: String(acc.accountType || '').trim(),
    accountNumber: String(acc.accountNumber || '').trim(),
    accountHolder: String(acc.accountHolder || '').trim(),
    idNumber: String(acc.idNumber || '').trim(),
    ...(acc.email ? { email: String(acc.email).trim() } : {}),
  })

  // 1. Coincidencia exacta por últimos dígitos de cuenta destino (mínimo 4 dígitos)
  if (destDigits.length >= 4) {
    const suffix = destDigits.slice(-4)
    const byAccount = candidates.find((acc) => {
      const accDigits = String(acc?.accountNumber || '').replace(/\D/g, '')
      return accDigits.length >= 4 && (accDigits === destDigits || accDigits.endsWith(suffix))
    })
    if (byAccount) return formatAccount(byAccount)
  }

  // 2. Coincidencia por nombre normalizado del banco
  if (normalizedBank) {
    const byBank = candidates.find(
      (acc) => normalizeBankName(acc?.bankName) === normalizedBank || acc?.accountNumber === bankName
    )
    if (byBank) return formatAccount(byBank)
  }

  return undefined
}

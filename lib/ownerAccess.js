function normalizePhone(value) {
  const digits = String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '')
  if (!digits) return ''
  return digits.startsWith('0') ? `62${digits.slice(1)}` : digits
}

export function isSuspendedOwnerNumber(sender, suspendedNumbers = global.suspendedOwnerNumbers || []) {
  const senderId = String(sender || '').trim()
  const senderNumbers = new Set([
    normalizePhone(senderId),
    normalizePhone(global.lids?.[senderId]),
    normalizePhone(global.db?.data?.lids?.[senderId])
  ].filter(Boolean))
  if (!senderNumbers.size) return false
  const suspended = new Set(
    (Array.isArray(suspendedNumbers) ? suspendedNumbers : [suspendedNumbers])
      .map(normalizePhone)
      .filter(Boolean)
  )
  return [...senderNumbers].some(number => suspended.has(number))
}

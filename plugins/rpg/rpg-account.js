import { randomBytes } from 'node:crypto'
import { sendRpgConfirmButtons } from '../../lib/rpgActionButtons.js'
import {
  cloneRpgAccountData,
  getRpgAccountBackups,
  isRpgAccountDisabled,
  prepareRpgAccountRestore,
  prepareRpgAccountTransfer,
  summarizeRpgAccount
} from '../../lib/rpgAccount.js'

const CONFIRMATION_TTL = 2 * 60 * 1000

function normalizeJid(conn, value) {
  let jid = String(value || '').trim()
  if (!jid) return ''
  if (typeof conn?.decodeJid === 'function') jid = conn.decodeJid(jid) || jid
  if (jid.includes('@')) return jid.split(':')[0]
  const digits = jid.replace(/\D/g, '')
  if (!digits) return ''
  return `${digits.startsWith('0') ? `62${digits.slice(1)}` : digits}@s.whatsapp.net`
}

function getAccountKey(users, jid) {
  if (Object.prototype.hasOwnProperty.call(users, jid)) return jid
  const digits = jid.split('@')[0].replace(/\D/g, '')
  const match = Object.keys(users).find(key => key.split('@')[0].replace(/\D/g, '') === digits)
  return match || jid
}

function getSelfJid(m, conn, users) {
  return getAccountKey(users, normalizeJid(conn, m.sender))
}

function getPhoneTokens(text) {
  return String(text || '').match(/\+?\d{7,15}/g) || []
}

export function getTransferPair(m, conn, text, selfJid, users) {
  const mentions = (m.mentionedJid || [])
    .map(jid => getAccountKey(users, normalizeJid(conn, jid)))
    .filter(Boolean)
  const quoted = m.quoted?.sender
    ? getAccountKey(users, normalizeJid(conn, m.quoted.sender))
    : ''

  if (quoted && mentions.length) return { source: quoted, target: mentions[0] }
  if (mentions.length > 1) return { source: mentions[0], target: mentions[1] }
  if (quoted) return { source: quoted, target: selfJid }
  if (mentions.length === 1) return { source: mentions[0], target: selfJid }

  const phoneTokens = getPhoneTokens(text)
  if (phoneTokens.length > 1) {
    return {
      source: getAccountKey(users, normalizeJid(conn, phoneTokens[0])),
      target: getAccountKey(users, normalizeJid(conn, phoneTokens[1]))
    }
  }
  if (phoneTokens.length === 1) {
    return {
      source: selfJid,
      target: getAccountKey(users, normalizeJid(conn, phoneTokens[0]))
    }
  }
  return null
}

function getSingleTarget(m, conn, text, selfJid, users) {
  const target = m.mentionedJid?.[0] || m.quoted?.sender
  if (target) return getAccountKey(users, normalizeJid(conn, target))
  const phone = getPhoneTokens(text)[0]
  return phone ? getAccountKey(users, normalizeJid(conn, phone)) : selfJid
}

function accountLabel(jid) {
  return `@${String(jid || '').split('@')[0]}`
}

function formatSummary(summary) {
  return `Level *${summary.level}* · Saldo *${summary.money}* · ` +
    `Tumpukan item *${summary.itemStacks}* (${summary.itemUnits} unit) · ` +
    `Riwayat *${summary.historyEntries}*`
}

function getConfirmations(data) {
  return data.rpgAccountConfirmations || (data.rpgAccountConfirmations = {})
}

function makeToken(confirmations) {
  let token
  do {
    token = randomBytes(5).toString('hex')
  } while (confirmations[token])
  return token
}

async function saveOrRollback(result) {
  try {
    if (typeof global.db?.write !== 'function') {
      throw new Error('Database tidak menyediakan fungsi penyimpanan.')
    }
    await global.db.write()
  } catch (error) {
    result?.rollback?.()
    throw error
  }
}

async function requestConfirmation(m, conn, usedPrefix, data, request, prompt) {
  const confirmations = getConfirmations(data)
  const now = Date.now()
  for (const [token, pending] of Object.entries(confirmations)) {
    if (now - Number(pending.createdAt) > CONFIRMATION_TTL) delete confirmations[token]
  }
  const token = makeToken(confirmations)
  confirmations[token] = { ...request, requestedBy: request.requestedBy, createdAt: now }
  try {
    if (typeof global.db?.write !== 'function') {
      throw new Error('Database tidak menyediakan fungsi penyimpanan.')
    }
    await global.db.write()
  } catch (error) {
    delete confirmations[token]
    throw error
  }
  return sendRpgConfirmButtons(conn, m, {
    text: prompt,
    fallbackText:
      `${prompt}\n\n> Konfirmasi: *${usedPrefix}rpgaccount confirm ${token}*\n` +
      `> Batal: *${usedPrefix}rpgaccount cancel ${token}*`,
    title: '✦ KONFIRMASI DATA RPG ✦',
    acceptText: '✅ Ya, lanjutkan',
    acceptCommand: `${usedPrefix}rpgaccount confirm ${token}`,
    cancelText: '↩️ Batalkan',
    cancelCommand: `${usedPrefix}rpgaccount cancel ${token}`,
    mentions: request.mentions || []
  })
}

async function handleConfirmation(m, { conn, text, usedPrefix, isOwner, selfJid, data }) {
  const [action, token, ...extra] = String(text || '').trim().split(/\s+/).filter(Boolean)
  if (!['confirm', 'cancel'].includes(String(action || '').toLowerCase())) return null
  if (!isOwner) return m.reply('❌ Hanya Owner yang dapat mengonfirmasi perubahan data RPG.')
  if (!token || extra.length) return m.reply(`Format: *${usedPrefix}rpgaccount ${action} <kode>*`)

  const confirmations = getConfirmations(data)
  const pending = confirmations[token]
  if (!pending || pending.requestedBy !== selfJid) {
    return m.reply('❌ Konfirmasi tidak ditemukan atau bukan milik akunmu.')
  }
  if (Date.now() - Number(pending.createdAt) > CONFIRMATION_TTL) {
    delete confirmations[token]
    await global.db.write()
    return m.reply('⌛ Konfirmasi sudah kedaluwarsa. Jalankan perintah kembali untuk membuat konfirmasi baru.')
  }
  if (action.toLowerCase() === 'cancel') {
    delete confirmations[token]
    await global.db.write()
    return m.reply('↩️ Permintaan dibatalkan. Tidak ada data yang diubah.')
  }

  let result
  const previousAccount = data.users?.[pending.target]
    ? cloneRpgAccountData(data.users[pending.target])
    : null
  try {
    if (pending.action === 'transfer') {
      result = prepareRpgAccountTransfer(data, pending.source, pending.target, selfJid)
    } else if (pending.action === 'restore') {
      result = prepareRpgAccountRestore(data, pending.target, pending.backupId)
    } else if (pending.action === 'toggle') {
      const account = data.users?.[pending.target]
      if (!account) throw new Error('Akun target tidak ditemukan.')
      account.rpgDisabled = pending.disabled
      if (pending.disabled) {
        account.rpgDisabledAt = Date.now()
        account.rpgDisabledBy = selfJid
      } else {
        delete account.rpgDisabledAt
        delete account.rpgDisabledBy
      }
      result = {
        rollback() {
          if (previousAccount) data.users[pending.target] = previousAccount
          else delete data.users[pending.target]
        }
      }
    } else {
      throw new Error('Jenis konfirmasi tidak dikenal.')
    }
    delete confirmations[token]
    await saveOrRollback({
      rollback() {
        result?.rollback?.()
        confirmations[token] = pending
      }
    })
  } catch (error) {
    console.error('[RPG account confirmation failed]', error?.message || error)
    return m.reply(`❌ Perubahan gagal disimpan: ${error.message}`)
  }

  if (pending.action === 'transfer') {
    return m.reply(
      `✅ *DATA RPG BERHASIL DIPINDAHKAN*\n\n` +
      `> Sumber: ${accountLabel(pending.source)} (dinonaktifkan)\n` +
      `> Tujuan: ${accountLabel(pending.target)}\n` +
      `> Data sebelum: ${formatSummary(result.before)}\n` +
      `> Data sesudah: ${formatSummary(result.after)}\n` +
      `> Catatan terkait: *${result.externalCount}*\n` +
      `> Backup data tujuan: *${result.backupId}*`,
      null,
      { mentions: [pending.source, pending.target] }
    )
  }
  if (pending.action === 'restore') {
    return m.reply(
      `✅ *BACKUP RPG BERHASIL DIPULIHKAN*\n\n` +
      `> Akun: ${accountLabel(pending.target)}\n` +
      `> Data sebelum: ${formatSummary(result.before)}\n` +
      `> Data sesudah: ${formatSummary(result.after)}\n` +
      `> Catatan dipulihkan: *${result.externalCount}*`,
      null,
      { mentions: [pending.target] }
    )
  }
  return m.reply(
    `✅ RPG ${accountLabel(pending.target)} sekarang *${pending.disabled ? 'NONAKTIF' : 'AKTIF'}*.`,
    null,
    { mentions: [pending.target] }
  )
}

let handler = async (m, { conn, text = '', usedPrefix = '.', command, isOwner }) => {
  if (!isOwner) return m.reply('❌ Fitur pengelolaan akun RPG hanya dapat digunakan Owner.')
  const data = global.db?.data
  if (!data || !data.users) return m.reply('❌ Database akun belum tersedia.')

  const users = data.users
  const selfJid = getSelfJid(m, conn, users)
  const args = String(text).trim().split(/\s+/).filter(Boolean)
  const action = String(command || '').toLowerCase()
  const firstArg = String(args[0] || '').toLowerCase()

  const confirmationResult = await handleConfirmation(m, {
    conn, text, usedPrefix, isOwner, selfJid, data
  })
  if (confirmationResult !== null) return confirmationResult

  if (action === 'rpguser' || action === 'rpgdisable' || action === 'rpgenable') {
    const subAction = action === 'rpgdisable'
      ? 'off'
      : action === 'rpgenable'
        ? 'on'
        : firstArg
    const targetText = action === 'rpguser' ? args.slice(1).join(' ') : args.join(' ')
    const target = getSingleTarget(m, conn, targetText, selfJid, users)
    const account = users[target]

    if (['', 'status', 'cek'].includes(subAction)) {
      if (!account) return m.reply('❌ Akunmu belum terdaftar di database RPG.')
      return m.reply(
        `📋 Status RPG ${accountLabel(target)}: *${isRpgAccountDisabled(account) ? 'NONAKTIF' : 'AKTIF'}*.\n` +
        `> Gunakan *${usedPrefix}rpguser off/on [@tag/reply]* untuk mengatur status.`,
        null,
        { mentions: [target] }
      )
    }
    if (!['off', 'disable', 'on', 'enable'].includes(subAction)) {
      return m.reply(
        `Format:\n` +
        `> *${usedPrefix}rpguser* — cek status akun sendiri\n` +
        `> *${usedPrefix}rpguser off/on [@tag/reply]* — nonaktifkan/aktifkan akun\n` +
        `> *${usedPrefix}rpgtransfer @sumber* — pindahkan sumber ke akun Owner/Co-Owner yang menjalankan perintah\n` +
        `> *${usedPrefix}rpgtransfer @sumber @tujuan* — pindahkan akun antar pengguna\n` +
        `> *${usedPrefix}rpgtransfer list [@akun]* — daftar backup\n` +
        `> *${usedPrefix}rpgtransfer restore [kode] [@akun]* — pulihkan backup`
      )
    }
    if (!account) return m.reply('❌ Akun target belum terdaftar di database.')
    const disabled = ['off', 'disable'].includes(subAction)
    if (isRpgAccountDisabled(account) === disabled) {
      return m.reply(`ℹ️ RPG ${accountLabel(target)} sudah ${disabled ? 'nonaktif' : 'aktif'}.`, null, { mentions: [target] })
    }
    const state = disabled ? 'NONAKTIF' : 'AKTIF'
    return requestConfirmation(m, conn, usedPrefix, data, {
      action: 'toggle',
      target,
      disabled,
      requestedBy: selfJid,
      mentions: [target]
    },
    `╭─❏「 ⚙️ KONFIRMASI STATUS RPG 」❏\n` +
    `│ Akun: ${accountLabel(target)}\n` +
    `╰─━━━━━━━━━━━━━━─\n\n` +
    `Status sebelum: *${isRpgAccountDisabled(account) ? 'NONAKTIF' : 'AKTIF'}*\n` +
    `Status sesudah: *${state}*\n\n` +
    `Akun nonaktif tidak dapat memakai fitur RPG dan disaring dari leaderboard.\n` +
    `Konfirmasi berlaku selama 2 menit.`,
    ).catch(error => {
      console.error('[RPG account toggle request failed]', error?.message || error)
      return m.reply(`❌ Konfirmasi gagal disimpan: ${error.message}`)
    })
  }

  const transferArgs = [...args]
  if (['copy', 'copydata', 'move', 'transfer'].includes(firstArg)) transferArgs.shift()
  const transferText = transferArgs.join(' ')

  if (['list', 'backups', 'backup'].includes(firstArg)) {
    const targetText = args.slice(1).join(' ')
    const target = getSingleTarget(m, conn, targetText, selfJid, users)
    const backups = getRpgAccountBackups(data, target)
    if (!backups.length) return m.reply(`ℹ️ Belum ada backup RPG untuk ${accountLabel(target)}.`, null, { mentions: [target] })
    const lines = backups.slice(-20).reverse().map(backup =>
      `> *${backup.id}* · ${new Date(backup.createdAt).toLocaleString('id-ID')}${backup.restoredAt ? ' · dipulihkan' : ''}`
    )
    return m.reply(
      `╭─❏「 🗃️ BACKUP RPG 」❏\n` +
      `│ ${accountLabel(target)} · ${backups.length} backup\n` +
      `╰─━━━━━━━━━━━━━━─\n\n` +
      `${lines.join('\n')}\n\n` +
      `Pulihkan dengan *${usedPrefix}rpgtransfer restore <kode> [@akun]*`,
      null,
      { mentions: [target] }
    )
  }

  if (firstArg === 'restore') {
    const backupId = args[1]
    const target = getSingleTarget(m, conn, args.slice(2).join(' '), selfJid, users)
    const backups = getRpgAccountBackups(data, target)
    const backup = backupId ? backups.find(item => item.id === backupId) : backups[backups.length - 1]
    if (!backup) return m.reply('❌ Backup tidak ditemukan. Gunakan *rpgtransfer list* untuk melihat backup tersedia.')
    const before = summarizeRpgAccount(users[target])
    const after = summarizeRpgAccount(backup.accountExisted ? backup.account : null)
    return requestConfirmation(m, conn, usedPrefix, data, {
      action: 'restore',
      target,
      backupId: backup.id,
      requestedBy: selfJid,
      mentions: [target]
    },
    `╭─❏「 🗃️ KONFIRMASI RESTORE RPG 」❏\n` +
    `│ Akun: ${accountLabel(target)}\n` +
    `│ Backup: *${backup.id}*\n` +
    `╰─━━━━━━━━━━━━━━─\n\n` +
    `Data sebelum: ${formatSummary(before)}\n` +
    `Data sesudah: ${formatSummary(after)}\n\n` +
    `Data akun tujuan akan diganti sesuai backup. Konfirmasi berlaku selama 2 menit.`,
    ).catch(error => {
      console.error('[RPG account restore request failed]', error?.message || error)
      return m.reply(`❌ Konfirmasi gagal disimpan: ${error.message}`)
    })
  }

  const pair = getTransferPair(m, conn, transferText, selfJid, users)
  if (!pair) {
    return m.reply(
      `Format:\n` +
      `> *${usedPrefix}rpgtransfer @sumber* — pindahkan sumber ke akun Owner/Co-Owner yang menjalankan perintah\n` +
      `> *${usedPrefix}rpgtransfer @sumber @tujuan* — pindahkan antar pengguna\n` +
      `> Reply pesan sumber lalu jalankan *${usedPrefix}rpgtransfer* untuk memindah ke akunmu\n` +
      `> Bisa juga gunakan dua nomor: *${usedPrefix}rpgtransfer nomor_lama nomor_baru*`
    )
  }
  if (pair.source === pair.target) return m.reply('❌ Akun sumber dan tujuan harus berbeda.')
  if (!users[pair.source]) return m.reply(`❌ Data sumber ${accountLabel(pair.source)} tidak ditemukan.`, null, { mentions: [pair.source] })

  const sourceSummary = summarizeRpgAccount(users[pair.source])
  const targetSummary = summarizeRpgAccount(users[pair.target])
  const targetExists = Object.prototype.hasOwnProperty.call(users, pair.target)
  return requestConfirmation(m, conn, usedPrefix, data, {
    action: 'transfer',
    source: pair.source,
    target: pair.target,
    requestedBy: selfJid,
    mentions: [pair.source, pair.target]
  },
  `╭─❏「 🔁 KONFIRMASI PINDAH DATA RPG 」❏\n` +
  `│ Sumber: ${accountLabel(pair.source)}\n` +
  `│ Tujuan: ${accountLabel(pair.target)}\n` +
  `╰─━━━━━━━━━━━━━━─\n\n` +
  `DATA TUJUAN SEBELUM\n> ${targetExists ? formatSummary(targetSummary) : 'Akun belum memiliki data RPG'}\n\n` +
  `DATA TUJUAN SESUDAH\n> ${formatSummary(sourceSummary)}\n\n` +
  `> Data tujuan lama akan di-backup sebelum diganti.\n` +
  `> Sumber tetap tersimpan, tetapi akun RPG-nya akan dinonaktifkan.\n` +
  `> Hak Owner/Premium dan identitas akun tujuan tidak ikut berubah.\n\n` +
  `Konfirmasi berlaku selama 2 menit.`,
  ).catch(error => {
    console.error('[RPG account transfer request failed]', error?.message || error)
    return m.reply(`❌ Konfirmasi gagal disimpan: ${error.message}`)
  })
}

handler.help = [
  'rpgtransfer @sumber (pindahkan RPG sumber ke akun Owner/Co-Owner)',
  'rpgtransfer @sumber @tujuan',
  'rpgtransfer list/restore [kode] [@akun]',
  'rpguser [off/on] [@tag/reply]'
]
handler.tags = ['rpg']
handler.command = /^(rpgaccount|rpgtransfer|rpgcopy|rpguser|rpgdisable|rpgenable)$/i
handler.owner = true
export default handler

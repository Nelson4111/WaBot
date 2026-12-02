import assert from 'node:assert/strict'
import {
  findDisabledRpgAccount,
  getRpgAccountBackups,
  isRpgAccountDisabled,
  prepareRpgAccountRestore,
  prepareRpgAccountTransfer,
  summarizeRpgAccount
} from '../lib/rpgAccount.js'
import { isSuspendedOwnerNumber } from '../lib/ownerAccess.js'
import { getTransferPair } from '../plugins/rpg/rpg-account.js'

const sourceJid = '6281111111111@s.whatsapp.net'
const targetJid = '6282222222222@s.whatsapp.net'
const ownerJid = '6289999999999@s.whatsapp.net'
const source = {
  name: 'Sumber',
  premium: true,
  isCoOwner: true,
  level: 50,
  money: '9000',
  rpg: {
    level: 60,
    inventory: { potion: 3, ore: 2 },
    history: [{ action: 'mine' }]
  }
}
const target = {
  name: 'Tujuan',
  premium: false,
  isCoOwner: false,
  level: 2,
  money: '100',
  rpg: { level: 3, inventory: { bread: 1 }, history: [] }
}
const data = {
  users: {
    [sourceJid]: source,
    [targetJid]: target
  },
  crime: {
    [sourceJid]: { counts: { robbery: 2 } },
    [targetJid]: { counts: { theft: 1 } }
  },
  casinoRooms: {
    room1: {
      contributions: {
        [sourceJid]: 25,
        [targetJid]: 8
      }
    }
  }
}

assert.equal(isRpgAccountDisabled(source), false)
assert.equal(summarizeRpgAccount(source).itemStacks, 2)
assert.equal(summarizeRpgAccount(source).historyEntries, 1)

const transfer = prepareRpgAccountTransfer(data, sourceJid, targetJid, 'owner@s.whatsapp.net')
assert.equal(transfer.before.level, 3)
assert.equal(transfer.after.level, 60)
assert.equal(transfer.externalCount, 2)
assert.equal(data.users[targetJid].name, 'Tujuan')
assert.equal(data.users[targetJid].premium, false)
assert.equal(data.users[targetJid].isCoOwner, false)
assert.equal(data.users[targetJid].rpg.level, 60)
assert.equal(data.users[targetJid].rpgDisabled, false)
assert.equal(data.users[sourceJid].rpgDisabled, true)
assert.equal(data.crime[targetJid].counts.robbery, 2)
assert.equal(data.casinoRooms.room1.contributions[targetJid], 25)
assert.equal(data.crime[sourceJid].counts.robbery, 2)
assert.equal(isRpgAccountDisabled(data.users[sourceJid]), true)
assert.deepEqual(findDisabledRpgAccount([sourceJid], data.users)?.jid, sourceJid)

const backups = getRpgAccountBackups(data, targetJid)
assert.equal(backups.length, 1)
assert.equal(backups[0].id, transfer.backupId)
const restore = prepareRpgAccountRestore(data, targetJid, transfer.backupId)
assert.equal(restore.before.level, 60)
assert.equal(data.users[targetJid].rpg.level, 3)
assert.equal(data.crime[targetJid].counts.theft, 1)
assert.equal(data.casinoRooms.room1.contributions[targetJid], 8)

const newTargetJid = '6283333333333@s.whatsapp.net'
const secondTransfer = prepareRpgAccountTransfer(data, sourceJid, newTargetJid, 'owner@s.whatsapp.net')
const restoreNewTarget = prepareRpgAccountRestore(data, newTargetJid, secondTransfer.backupId)
assert.equal(restoreNewTarget.after.level, 0)
assert.equal(Object.hasOwn(data.users, newTargetJid), false)

const rollbackTargetJid = '6284444444444@s.whatsapp.net'
data.users[sourceJid].rpgDisabled = false
delete data.users[sourceJid].rpgDisabledAt
delete data.users[sourceJid].rpgDisabledBy
const rollbackTransfer = prepareRpgAccountTransfer(data, sourceJid, rollbackTargetJid, 'owner@s.whatsapp.net')
rollbackTransfer.rollback()
assert.equal(Object.hasOwn(data.users, rollbackTargetJid), false)
assert.equal(data.users[sourceJid].rpgDisabled, false)
assert.equal(getRpgAccountBackups(data, rollbackTargetJid).length, 0)
assert.equal(Object.hasOwn(data.crime, rollbackTargetJid), false)

assert.equal(isSuspendedOwnerNumber('082228638623@s.whatsapp.net', ['6282228638623']), true)
assert.equal(isSuspendedOwnerNumber('6283170999122@s.whatsapp.net', ['6282228638623']), false)
assert.deepEqual(
  getTransferPair(
    { mentionedJid: [sourceJid] },
    { decodeJid: jid => jid },
    '',
    ownerJid,
    { [sourceJid]: source, [ownerJid]: {} }
  ),
  { source: sourceJid, target: ownerJid }
)
const previousLids = global.lids
global.lids = { '123456@lid': '6282228638623@s.whatsapp.net' }
assert.equal(isSuspendedOwnerNumber('123456@lid', ['6282228638623']), true)
global.lids = previousLids

console.log('rpg account transfer tests passed')

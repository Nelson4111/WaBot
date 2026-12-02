import assert from 'node:assert/strict'
import {
  findDisabledRpgAccount,
  getRpgAccountBackups,
  isRpgAccountDisabled,
  prepareRpgAccountRestore,
  prepareRpgAccountReset,
  prepareRpgAccountTransfer,
  summarizeRpgAccount
} from '../lib/rpgAccount.js'
import { isSuspendedOwnerNumber } from '../lib/ownerAccess.js'
import { getTransferPair } from '../plugins/rpg/rpg-account.js'

const sourceJid = '6281111111111@s.whatsapp.net'
const targetJid = '6282222222222@s.whatsapp.net'
const ownerJid = '6289999999999@s.whatsapp.net'
const otherMemberJid = '6285555555555@s.whatsapp.net'
const source = {
  name: 'Sumber',
  premium: true,
  isCoOwner: true,
  level: 50,
  money: '9000',
  settings: { leaderboard: { hideMoney: true } },
  rpg: {
    level: 60,
    bank: '7200',
    inventory: { potion: 3, ore: 2 },
    pets: [{ name: 'Kucing', level: 7 }],
    harem: [{ name: 'Pasangan', level: 12 }],
    shelterKids: [{ nama: 'Anak Shelter' }],
    shelterPets: [{ tipe: 'kucing', shelterStatus: { reason: 'runaway' } }],
    shelterLivestock: [{ type: 'sapi', count: 2 }],
    maxLadang: 2,
    ladang: { 1: { jenis: 'padi', waktuTanam: 123 } },
    stellarCredit: 250,
    auctionBids: { itemA: { amount: 300, jid: sourceJid } },
    auctionVault: { itemA: 1 },
    history: [{ action: 'mine' }]
  }
}
const target = {
  name: 'Tujuan',
  premium: false,
  isCoOwner: false,
  level: 2,
  money: '100',
  settings: { leaderboard: { hideMoney: false } },
  rpg: { level: 3, inventory: { bread: 1 }, history: [] }
}
const data = {
  money: {
    [sourceJid]: '8950',
    [targetJid]: '100'
  },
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
      master: sourceJid,
      contributions: {
        [sourceJid]: 25,
        [targetJid]: 8
      },
      players: [sourceJid, targetJid]
    }
  },
  auctionHouse: {
    bids: { itemA: [{ jid: sourceJid, amount: 300 }] },
    pendingConfirmations: { [sourceJid]: { jid: sourceJid, amount: 400 } }
  },
  shelter: {
    totalValue: 150,
    money: 100,
    items: { bread: 2 },
    donations: [{ donor: sourceJid, kind: 'money', value: 50 }]
  },
  routineCooldown: { [sourceJid]: 123 },
  prisonStats: { [sourceJid]: { routine: 2, talk: 4 } },
  prisonVisits: {
    [sourceJid]: [{ visitor: otherMemberJid, at: 1 }],
    [otherMemberJid]: [{ visitor: sourceJid, at: 2 }]
  },
  prisonBreakouts: {
    'test-group@g.us': { creator: sourceJid, players: [sourceJid, targetJid], createdAt: 1 }
  },
  temp: {
    kawin: { [sourceJid]: { h1: 'sapi', h2: 'kambing', waktu: 1 } },
    petTransfers: {
      [otherMemberJid]: { from: sourceJid, to: otherMemberJid, pet: { tipe: 'sapi' } }
    }
  },
  fitnahHukuman: {
    [sourceJid]: { cooldown: 123 }
  },
  fitnahPending: {
    [otherMemberJid]: {
      id: 'pending-source-crime',
      sender: sourceJid,
      target: otherMemberJid,
      wager: 50
    }
  },
  penjara: [sourceJid, targetJid, otherMemberJid],
  guilds: {
    Sumber: {
      leader: sourceJid,
      members: [sourceJid, targetJid],
      contribution: { [sourceJid]: 12, [targetJid]: 3 },
      pendingLoot: { [sourceJid]: { gold: 4 } }
    },
    Tujuan: {
      leader: targetJid,
      members: [targetJid, otherMemberJid],
      contribution: { [targetJid]: 8, [otherMemberJid]: 2 }
    },
    TujuanKosong: {
      leader: targetJid,
      members: [targetJid]
    }
  },
  mountTeams: {
    team1: {
      leader: sourceJid,
      members: [sourceJid, targetJid]
    },
    team2: {
      leader: targetJid,
      members: [targetJid, otherMemberJid]
    },
    teamEmpty: {
      leader: targetJid,
      members: [targetJid]
    }
  }
}

assert.equal(isRpgAccountDisabled(source), false)
assert.equal(summarizeRpgAccount(source).itemStacks, 2)
assert.equal(summarizeRpgAccount(source).historyEntries, 1)
assert.equal(summarizeRpgAccount(source).bank, '7200')
assert.equal(summarizeRpgAccount(source).pets, 1)
assert.equal(summarizeRpgAccount(source).relationships, 1)

const transfer = prepareRpgAccountTransfer(data, sourceJid, targetJid, 'owner@s.whatsapp.net')
assert.equal(transfer.before.level, 3)
assert.equal(transfer.after.level, 60)
assert.ok(transfer.externalCount >= 20)
assert.equal(data.users[targetJid].name, 'Tujuan')
assert.equal(data.users[targetJid].premium, false)
assert.equal(data.users[targetJid].isCoOwner, false)
assert.equal(data.users[targetJid].rpg.level, 60)
assert.deepEqual(data.users[targetJid].settings, { leaderboard: { hideMoney: true } })
assert.equal(data.users[targetJid].rpg.bank, '7200')
assert.equal(data.users[targetJid].money, 9000)
assert.equal(data.users[targetJid].rpgLastTransferBackupId, transfer.backupId)
assert.deepEqual(data.users[targetJid].rpg.pets, [{ name: 'Kucing', level: 7 }])
assert.deepEqual(data.users[targetJid].rpg.harem, [{ name: 'Pasangan', level: 12 }])
assert.deepEqual(data.users[targetJid].rpg.shelterKids, [{ nama: 'Anak Shelter' }])
assert.deepEqual(data.users[targetJid].rpg.shelterPets, [{ tipe: 'kucing', shelterStatus: { reason: 'runaway' } }])
assert.deepEqual(data.users[targetJid].rpg.shelterLivestock, [{ type: 'sapi', count: 2 }])
assert.deepEqual(data.users[targetJid].rpg.ladang, { 1: { jenis: 'padi', waktuTanam: 123 } })
assert.equal(data.users[targetJid].rpg.stellarCredit, 250)
assert.deepEqual(data.users[targetJid].rpg.auctionBids, { itemA: { amount: 300, jid: targetJid } })
assert.deepEqual(data.users[targetJid].rpg.auctionVault, { itemA: 1 })
assert.equal(data.users[targetJid].rpgDisabled, false)
assert.equal(data.users[sourceJid].rpgDisabled, true)
assert.equal(data.users[sourceJid].rpg.bank, '7200')
assert.equal(data.money[targetJid], '9000')
assert.equal(data.shelter.totalValue, 150)
assert.equal(data.shelter.donations[0].donor, targetJid)
assert.equal(data.crime[targetJid].counts.robbery, 2)
assert.equal(data.casinoRooms.room1.contributions[targetJid], 25)
assert.deepEqual(data.casinoRooms.room1.players, [targetJid])
assert.equal(data.casinoRooms.room1.master, targetJid)
assert.deepEqual(data.auctionHouse.bids.itemA, [{ jid: targetJid, amount: 300 }])
assert.deepEqual(data.auctionHouse.pendingConfirmations[targetJid], { jid: targetJid, amount: 400 })
assert.equal(data.routineCooldown[targetJid], 123)
assert.deepEqual(data.prisonStats[targetJid], { routine: 2, talk: 4 })
assert.deepEqual(data.prisonVisits[targetJid], [{ visitor: otherMemberJid, at: 1 }])
assert.deepEqual(data.prisonVisits[otherMemberJid], [{ visitor: targetJid, at: 2 }])
assert.deepEqual(data.prisonBreakouts['test-group@g.us'], {
  creator: targetJid, players: [targetJid], createdAt: 1
})
assert.deepEqual(data.temp.kawin[targetJid], { h1: 'sapi', h2: 'kambing', waktu: 1 })
assert.equal(data.temp.petTransfers[otherMemberJid].from, targetJid)
assert.deepEqual(data.fitnahHukuman[targetJid], { cooldown: 123 })
assert.deepEqual(data.fitnahPending, {})
assert.deepEqual(data.penjara, [targetJid, otherMemberJid])
assert.equal(data.guilds.Sumber.leader, targetJid)
assert.deepEqual(data.guilds.Sumber.members, [targetJid])
assert.deepEqual(data.guilds.Sumber.contribution, { [targetJid]: 12 })
assert.deepEqual(data.guilds.Sumber.pendingLoot, { [targetJid]: { gold: 4 } })
assert.equal(data.guilds.Tujuan.leader, otherMemberJid)
assert.deepEqual(data.guilds.Tujuan.members, [otherMemberJid])
assert.deepEqual(data.guilds.Tujuan.contribution, { [otherMemberJid]: 2 })
assert.equal(Object.hasOwn(data.guilds, 'TujuanKosong'), false)
assert.equal(data.mountTeams.team1.leader, targetJid)
assert.deepEqual(data.mountTeams.team1.members, [targetJid])
assert.equal(data.mountTeams.team2.leader, otherMemberJid)
assert.deepEqual(data.mountTeams.team2.members, [otherMemberJid])
assert.equal(Object.hasOwn(data.mountTeams, 'teamEmpty'), false)
assert.equal(data.crime[sourceJid].counts.robbery, 2)
assert.equal(isRpgAccountDisabled(data.users[sourceJid]), true)
assert.deepEqual(findDisabledRpgAccount([sourceJid], data.users)?.jid, sourceJid)

const backups = getRpgAccountBackups(data, targetJid)
assert.equal(backups.length, 1)
assert.equal(backups[0].id, transfer.backupId)
const restore = prepareRpgAccountRestore(data, targetJid, transfer.backupId)
assert.equal(restore.before.level, 60)
assert.equal(data.users[targetJid].rpg.level, 3)
assert.deepEqual(data.users[targetJid].settings, { leaderboard: { hideMoney: false } })
assert.equal(data.money[targetJid], '100')
assert.equal(data.shelter.donations[0].donor, sourceJid)
assert.equal(data.crime[targetJid].counts.theft, 1)
assert.equal(data.casinoRooms.room1.contributions[targetJid], 8)
assert.equal(data.fitnahHukuman[targetJid], undefined)
assert.deepEqual(data.fitnahPending, {})
assert.deepEqual(data.penjara, [sourceJid, targetJid, otherMemberJid])
assert.deepEqual(data.auctionHouse.bids.itemA, [{ jid: sourceJid, amount: 300 }])
assert.equal(data.auctionHouse.pendingConfirmations[targetJid], undefined)
assert.equal(data.routineCooldown[targetJid], undefined)
assert.equal(data.prisonStats[targetJid], undefined)
assert.equal(data.prisonVisits[targetJid], undefined)
assert.deepEqual(data.prisonVisits[otherMemberJid], [{ visitor: sourceJid, at: 2 }])
assert.deepEqual(data.prisonBreakouts['test-group@g.us'], {
  creator: sourceJid, players: [sourceJid, targetJid], createdAt: 1
})
assert.equal(data.temp.kawin[targetJid], undefined)
assert.equal(data.temp.petTransfers[otherMemberJid].from, sourceJid)
assert.equal(data.users[targetJid].rpgLastTransferBackupId, undefined)
assert.equal(data.guilds.Sumber.leader, sourceJid)
assert.deepEqual(data.guilds.Sumber.members, [sourceJid, targetJid])
assert.deepEqual(data.guilds.Sumber.contribution, { [sourceJid]: 12, [targetJid]: 3 })
assert.equal(data.guilds.Tujuan.leader, targetJid)
assert.deepEqual(data.guilds.Tujuan.members, [targetJid, otherMemberJid])
assert.deepEqual(data.guilds.Tujuan.contribution, { [targetJid]: 8, [otherMemberJid]: 2 })
assert.equal(data.guilds.TujuanKosong.leader, targetJid)
assert.deepEqual(data.guilds.TujuanKosong.members, [targetJid])
assert.deepEqual(data.mountTeams.team1.members, [sourceJid, targetJid])
assert.equal(data.mountTeams.team2.leader, targetJid)
assert.deepEqual(data.mountTeams.team2.members, [targetJid, otherMemberJid])
assert.equal(data.mountTeams.teamEmpty.leader, targetJid)
assert.deepEqual(data.mountTeams.teamEmpty.members, [targetJid])

const newTargetJid = '6283333333333@s.whatsapp.net'
const secondTransfer = prepareRpgAccountTransfer(data, sourceJid, newTargetJid, 'owner@s.whatsapp.net')
const restoreNewTarget = prepareRpgAccountRestore(data, newTargetJid, secondTransfer.backupId)
assert.equal(restoreNewTarget.after.level, 0)
assert.equal(Object.hasOwn(data.users, newTargetJid), false)

const rollbackTargetJid = '6284444444444@s.whatsapp.net'
data.users[sourceJid].rpgDisabled = false
delete data.users[sourceJid].rpgDisabledAt
delete data.users[sourceJid].rpgDisabledBy
data.fitnahPending[otherMemberJid] = {
  id: 'pending-rollback-crime',
  sender: sourceJid,
  target: otherMemberJid,
  wager: 20
}
const rollbackTransfer = prepareRpgAccountTransfer(data, sourceJid, rollbackTargetJid, 'owner@s.whatsapp.net')
rollbackTransfer.rollback()
assert.equal(Object.hasOwn(data.users, rollbackTargetJid), false)
assert.equal(data.users[sourceJid].rpgDisabled, false)
assert.equal(data.users[sourceJid].money, 9050)
assert.equal(data.fitnahPending[otherMemberJid].id, 'pending-rollback-crime')
assert.equal(getRpgAccountBackups(data, rollbackTargetJid).length, 0)
assert.equal(Object.hasOwn(data.crime, rollbackTargetJid), false)
assert.equal(data.guilds.Sumber.leader, sourceJid)
assert.equal(data.mountTeams.team1.leader, sourceJid)

const resetJid = '6286666666666@s.whatsapp.net'
const resetData = {
  users: {
    [resetJid]: {
      name: 'Reset',
      registered: true,
      isCoOwner: true,
      level: 44,
      exp: 1234,
      money: 700,
      settings: { leaderboard: { hideMoney: true } },
      rpg: {
        level: 35,
        exp: 90,
        bank: 400,
        inventory: { potion: 2 },
        pets: [{ name: 'Kucing' }],
        penjara: Date.now()
      }
    },
    [otherMemberJid]: { money: 100, rpg: {} }
  },
  money: {
    [resetJid]: '700',
    [otherMemberJid]: '25'
  },
  crime: {
    [resetJid]: { counts: { robbery: 8 } }
  },
  fitnahPending: {
    [resetJid]: {
      id: 'pending-target-crime',
      sender: otherMemberJid,
      target: resetJid,
      wager: 75
    },
    [otherMemberJid]: {
      id: 'pending-reset-crime',
      sender: resetJid,
      target: otherMemberJid,
      wager: 25
    }
  },
  penjara: [resetJid, otherMemberJid],
  prisonBreakouts: {
    'reset-group@g.us': { creator: resetJid, players: [resetJid, otherMemberJid], createdAt: 1 }
  },
  temp: {
    kawin: { [resetJid]: { h1: 'ayam', h2: 'kambing', waktu: 1 } },
    petTransfers: {
      [otherMemberJid]: { from: resetJid, to: otherMemberJid, pet: { tipe: 'kucing' } }
    }
  },
  guilds: {
    active: {
      leader: resetJid,
      members: [resetJid, otherMemberJid],
      contribution: { [resetJid]: 8, [otherMemberJid]: 3 }
    },
    empty: {
      leader: resetJid,
      members: [resetJid]
    }
  },
  mountTeams: {}
}
const reset = prepareRpgAccountReset(resetData, resetJid)
assert.equal(resetData.users[resetJid].level, 0)
assert.equal(resetData.users[resetJid].exp, 0)
assert.equal(resetData.users[resetJid].money, '0')
assert.equal(resetData.money[resetJid], undefined)
assert.deepEqual(resetData.users[resetJid].rpg, { level: 0, exp: 0, bank: '0' })
assert.equal(resetData.users[resetJid].registered, true)
assert.equal(resetData.users[resetJid].isCoOwner, true)
assert.deepEqual(resetData.users[resetJid].settings, { leaderboard: { hideMoney: true } })
assert.equal(resetData.users[resetJid].rpgDisabled, false)
assert.equal(resetData.users[otherMemberJid].money, 100)
assert.equal(resetData.money[otherMemberJid], '100')
assert.deepEqual(resetData.fitnahPending, {})
assert.deepEqual(resetData.penjara, [otherMemberJid])
assert.equal(resetData.temp.kawin[resetJid], undefined)
assert.equal(resetData.temp.petTransfers[otherMemberJid], undefined)
assert.equal(resetData.crime[resetJid], undefined)
assert.equal(resetData.guilds.active.leader, otherMemberJid)
assert.deepEqual(resetData.guilds.active.members, [otherMemberJid])
assert.equal(resetData.guilds.empty, undefined)
assert.equal(resetData.prisonBreakouts['reset-group@g.us'].creator, otherMemberJid)
assert.deepEqual(resetData.prisonBreakouts['reset-group@g.us'].players, [otherMemberJid])
assert.ok(resetData.rpgAccountBackups[resetJid][0].kind === 'reset')
const resetRestore = prepareRpgAccountRestore(resetData, resetJid, reset.backupId)
assert.equal(resetRestore.after.level, 44)
assert.equal(resetData.users[resetJid].money, 700)
assert.equal(resetData.money[resetJid], '725')
assert.equal(resetData.users[resetJid].rpg.inventory.potion, 2)
assert.equal(resetData.crime[resetJid].counts.robbery, 8)
assert.deepEqual(resetData.fitnahPending, {})
assert.deepEqual(resetData.penjara, [resetJid, otherMemberJid])
assert.deepEqual(resetData.temp.kawin[resetJid], { h1: 'ayam', h2: 'kambing', waktu: 1 })
assert.equal(resetData.temp.petTransfers[otherMemberJid].from, resetJid)
assert.equal(resetData.guilds.active.leader, resetJid)
assert.deepEqual(resetData.guilds.active.members, [resetJid, otherMemberJid])
assert.equal(resetData.prisonBreakouts['reset-group@g.us'].creator, resetJid)
assert.deepEqual(resetData.prisonBreakouts['reset-group@g.us'].players, [resetJid, otherMemberJid])

const rollbackResetJid = '6287777777777@s.whatsapp.net'
const rollbackResetData = {
  users: {
    [rollbackResetJid]: { money: 50, rpg: { level: 8 } },
    [otherMemberJid]: { money: 10 }
  },
  fitnahPending: {
    [rollbackResetJid]: {
      id: 'pending-reset-rollback',
      sender: otherMemberJid,
      target: rollbackResetJid,
      wager: 5
    }
  }
}
const rollbackReset = prepareRpgAccountReset(rollbackResetData, rollbackResetJid)
assert.equal(rollbackResetData.users[otherMemberJid].money, 15)
rollbackReset.rollback()
assert.equal(rollbackResetData.users[rollbackResetJid].money, 50)
assert.equal(rollbackResetData.users[rollbackResetJid].rpg.level, 8)
assert.equal(rollbackResetData.users[otherMemberJid].money, 10)
assert.equal(rollbackResetData.fitnahPending[rollbackResetJid].id, 'pending-reset-rollback')
assert.equal(getRpgAccountBackups(rollbackResetData, rollbackResetJid).length, 0)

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

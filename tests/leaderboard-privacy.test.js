import assert from 'node:assert/strict'
import {
  filterLeaderboardUsers,
  getLeaderboardUserIdentity,
  isLeaderboardBot
} from '../lib/leaderboardPrivacy.js'
import { filterRpgPanelUsers } from '../lib/rpgLeaderboard.js'

const mainBot = { user: { id: '6281111111111@s.whatsapp.net' } }
global.conn = mainBot
global.jadibots = new Map([
  ['6282222222222', { sock: { user: { id: '6282222222222@s.whatsapp.net' } } }]
])

assert.equal(isLeaderboardBot('6281111111111@s.whatsapp.net', mainBot), true)
assert.equal(isLeaderboardBot('6282222222222@s.whatsapp.net', mainBot), true)
assert.deepEqual(
  filterLeaderboardUsers(
    [
      '6281111111111@s.whatsapp.net',
      '6282222222222@s.whatsapp.net',
      '6283333333333@s.whatsapp.net',
      '123456789@lid',
      '123456789@s.whatsapp.net',
      'invalid@s.whatsapp.net',
      '6283333333333@newsletter'
    ],
    mainBot
  ),
  ['6283333333333@s.whatsapp.net']
)

const previousDb = global.db
const previousOwner = global.owner
global.owner = []
global.db = {
  data: {
    users: {
      '6284444444444@s.whatsapp.net': { rpgDisabled: true }
    }
  }
}
assert.deepEqual(
  filterLeaderboardUsers(
    ['6284444444444@s.whatsapp.net', '6285555555555@s.whatsapp.net'],
    mainBot
  ),
  ['6285555555555@s.whatsapp.net']
)
assert.deepEqual(
  filterRpgPanelUsers([
    '6284444444444@s.whatsapp.net',
    '6285555555555@s.whatsapp.net'
  ]),
  ['6285555555555@s.whatsapp.net']
)
global.db = previousDb
global.owner = previousOwner

const inGroupJid = '6281234567827@s.whatsapp.net'
const groupMetadata = {
  participants: [{ id: inGroupJid }]
}
assert.deepEqual(
  getLeaderboardUserIdentity(inGroupJid, { conn: mainBot, groupMetadata }),
  { isGroupMember: true, display: '@6281234567827', mention: inGroupJid }
)
assert.deepEqual(
  getLeaderboardUserIdentity('6282287654327@s.whatsapp.net', { conn: mainBot, groupMetadata }),
  { isGroupMember: false, display: '@+62 822xxx27', mention: null }
)
assert.deepEqual(
  getLeaderboardUserIdentity('123456789@lid', { conn: mainBot, groupMetadata }),
  { isGroupMember: false, display: '@pengguna', mention: null }
)

console.log('leaderboard privacy tests passed')

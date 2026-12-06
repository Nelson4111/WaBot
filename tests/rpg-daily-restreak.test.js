import assert from 'node:assert/strict'
import test from 'node:test'
import dailyHandler from '../plugins/rpg/rpg-daily.js'
import { getJakartaDate } from '../lib/userLimit.js'

test('daily restreak keeps the price calculated before claiming the daily reward', async () => {
  const previousDb = global.db
  const jid = '6281234567890@s.whatsapp.net'
  const now = Date.now()
  const previousDate = getJakartaDate(now - 3 * 24 * 60 * 60 * 1000)
  const player = {
    money: 2_500_000,
    dailyStreak: 2,
    dailyDate: previousDate,
    lastDaily: Date.parse(`${previousDate}T12:00:00+07:00`),
    rpg: { difficulty: 'normal' }
  }
  global.db = {
    data: { users: { [jid]: player } },
    write: async () => {}
  }

  const message = {
    sender: jid,
    chat: jid,
    reply: async text => text
  }
  const context = {
    conn: { sendInteractive: async () => ({ sent: true }) },
    usedPrefix: '.'
  }

  try {
    await dailyHandler(message, { ...context, text: '' })
    assert.equal(player.dailyRestreakCost, 200_000)
    assert.equal(player.rpg.dailyRestreakCost, 200_000)

    player.money = 5_000_000
    const response = await dailyHandler(message, { ...context, text: 'restreak' })

    assert.match(response, /Biaya: -Rp 200\.000/)
    assert.equal(player.money, 4_800_000)
    assert.equal(player.dailyStreak, 2)
    assert.equal(player.dailyRestreakCost, undefined)
    assert.equal(player.rpg.dailyRestreakCost, undefined)
  } finally {
    global.db = previousDb
  }
})

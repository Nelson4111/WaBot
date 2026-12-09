import assert from 'node:assert/strict'
import test from 'node:test'
import { findRpgEvent, isRpgEventActive } from '../lib/rpgEvents.js'

test('co-owner birthday event is discoverable and respects its active expiry', () => {
  const previousDb = global.db
  try {
    global.db = {
      data: {
        rpgEvents: {
          coowner_birthday: {
            startedAt: 1000,
            expiresAt: 2000
          }
        }
      }
    }

    const event = findRpgEvent('coowner birthday')
    assert.equal(event?.id, 'coowner_birthday')
    assert.equal(isRpgEventActive('coowner_birthday', 1500), true)
    assert.equal(isRpgEventActive('coowner_birthday', 2000), false)
  } finally {
    global.db = previousDb
  }
})

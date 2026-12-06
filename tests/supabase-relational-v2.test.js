import assert from 'node:assert/strict'
import test from 'node:test'
import SupabaseRelationalAdapter, {
  CURRENT_SCHEMA_VERSION,
  NORMALIZED_META_KEYS,
  SCHEMA_VERSION_KEY,
  detectChatType,
  deserializeAiSessionRow,
  deserializeCommandStatRow,
  deserializeCoupleRow,
  deserializeCrimeRow,
  deserializeGroupChatCountRow,
  deserializeGuildRow,
  deserializeRpgEventRow,
  deserializeTaxpayerRow,
  deserializeUserRpgRow,
  serializeAiSessionRow,
  serializeCommandStatRow,
  serializeCoupleRow,
  serializeCrimeRow,
  serializeGroupChatCountRow,
  serializeGuildRow,
  serializeRpgEventRow,
  serializeTaxpayerRow,
  serializeUserRpgRow
} from '../lib/supabaseRelationalAdapter.js'

/**
 * Helper: simulates Postgres storage (JSON round-trip with ::text stringification for text-cast columns)
 */
function createInMemorySupabaseBackend() {
  const tables = {
    users: new Map(),
    user_rpg: new Map(),
    chats: new Map(),
    taxpayers: new Map(),
    lid_mappings: new Map(),
    guilds: new Map(),
    couples: new Map(),
    crime_records: new Map(),
    ai_sessions: new Map(),
    command_stats: new Map(),
    group_chat_counts: new Map(),
    rpg_events: new Map(),
    bot_metadata: new Map()
  }

  const pkByTable = {
    users: 'jid',
    user_rpg: 'jid',
    chats: 'jid',
    taxpayers: 'jid',
    lid_mappings: 'lid',
    guilds: 'guild_key',
    couples: 'jid',
    crime_records: 'jid',
    ai_sessions: 'jid',
    command_stats: 'plugin',
    group_chat_counts: 'group_jid',
    rpg_events: 'event_key',
    bot_metadata: 'key'
  }

  const wireClone = obj => JSON.parse(JSON.stringify(obj, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))

  const toPostgrestRow = (table, row, select = '*') => {
    const out = wireClone(row)
    if (!select || select === '*') return out
    for (const part of select.split(',')) {
      const m = part.trim().match(/^([a-z0-9_]+):([a-z0-9_]+)::text$/i)
      if (!m) continue
      const [, alias, col] = m
      const v = out[col]
      if (v === null || v === undefined) {
        out[alias] = null
      } else if (typeof v === 'object') {
        out[alias] = JSON.stringify(v)
      } else {
        out[alias] = String(v)
      }
    }
    return out
  }

  const attachToAdapter = (adapter) => {
    adapter._saveLocalBackup = () => {}
    adapter._fetchAll = async (table, select = '*') => {
      const store = tables[table]
      if (!store) throw new Error(`Supabase HTTP 404: relation "${table}" does not exist`)
      return [...store.values()].map(r => toPostgrestRow(table, r, select))
    }
    adapter._batchUpsert = async (table, rows) => {
      const store = tables[table]
      const pk = pkByTable[table]
      for (const r of rows) {
        const cloned = wireClone(r)
        store.set(cloned[pk], cloned)
      }
    }
    adapter._batchDelete = async (table, _pkCol, keys) => {
      const store = tables[table]
      for (const k of keys) store.delete(k)
    }
  }

  return { tables, attachToAdapter }
}

test('detectChatType classifies all WhatsApp JID formats accurately', () => {
  assert.equal(detectChatType('1203630123456@g.us'), 'group')
  assert.equal(detectChatType('628123456789@s.whatsapp.net'), 'dm')
  assert.equal(detectChatType('12345678901234@lid'), 'lid')
  assert.equal(detectChatType('120363999@newsletter'), 'newsletter')
  assert.equal(detectChatType('status@broadcast'), 'broadcast')
  assert.equal(detectChatType('weird_id'), 'other')
})

test('domain serializers preserve absent keys, explicit nulls, booleans, 0, and extra fields losslessly', () => {
  const now = '2026-12-06T00:00:00.000Z'

  // user_rpg with explicit null, empty object, absent keys, and huge BigInt
  const rpgInput = {
    bank: 86720850464100575370972587600664864192337234029103234686350716242422996373088907842n,
    home: { level: 5, items: [] },
    pets: null,
    kids: [],
    customFutureField: { nested: 42 }
  }
  const rpgRow = serializeUserRpgRow('u@s.whatsapp.net', rpgInput, rpgInput.bank.toString(), now)
  assert.equal(rpgRow.pets, null)
  assert.equal(rpgRow.raw_rpg.pets, null)
  assert.equal(rpgRow.gacha, null)
  assert.equal(Object.hasOwn(rpgRow.raw_rpg, 'gacha'), false)
  const rpgOut = deserializeUserRpgRow({ ...rpgRow, bank_text: rpgRow.bank, home_text: JSON.stringify(rpgRow.home), kids_text: JSON.stringify(rpgRow.kids), raw_rpg_text: JSON.stringify(rpgRow.raw_rpg) })
  assert.deepEqual(rpgOut, rpgInput)

  // taxpayer
  const tpInput = { taxId: 'TAX-001', bills: [{ amount: 5000 }], payments: [], snapshots: [{ net: 100 }], extraFlag: true }
  assert.deepEqual(deserializeTaxpayerRow(serializeTaxpayerRow('u@s.whatsapp.net', tpInput, now)), tpInput)

  // guild with unicode key & non-promoted buffs
  const guildInput = { name: 'Twīly', leader: '6281@s.whatsapp.net', level: 10, exp: 99999, members: ['a', 'b'], buffAttack: 5, pendingLoot: { gold: 100 } }
  assert.deepEqual(deserializeGuildRow(serializeGuildRow('Twīly', guildInput, now)), guildInput)

  // couple with numeric charId + boolean isHusbu
  const coupleInput = { charId: 12345, charName: 'Alya', isHusbu: false, image: 'https://img.example/a.jpg' }
  assert.deepEqual(deserializeCoupleRow(serializeCoupleRow('u@s.whatsapp.net', coupleInput, now)), coupleInput)

  // crime with decimals and zero
  const crimeInput = { total: 12, ditangkap: 0, kabur: 3, pardonedScore: 1.5, begal: 4 }
  assert.deepEqual(deserializeCrimeRow(serializeCrimeRow('u@s.whatsapp.net', crimeInput, now)), crimeInput)

  // aiSession with object summary (NOT string!)
  const aiInput = { lastActivity: 1796560000000, summary: { topic: 'bot', turns: 5 }, messages: [{ role: 'user', content: 'hi' }] }
  const aiRow = serializeAiSessionRow('u@s.whatsapp.net', aiInput, now)
  assert.equal(aiRow.message_count, 1)
  assert.deepEqual(deserializeAiSessionRow(aiRow), aiInput)

  // command_stats
  const statInput = { total: 42, success: 40, last: 1796560000000, lastSuccess: 1796559999000 }
  assert.deepEqual(deserializeCommandStatRow(serializeCommandStatRow('menu.js', statInput, now)), statInput)

  // group_chat_counts
  const tcInput = { '6281@s.whatsapp.net': 50, '6282@s.whatsapp.net': 25 }
  const tcRow = serializeGroupChatCountRow('120363@g.us', tcInput, now)
  assert.equal(tcRow.member_count, 2)
  assert.equal(tcRow.total_messages, '75')
  assert.deepEqual(deserializeGroupChatCountRow(tcRow), tcInput)

  // rpg_events
  const evInput = { startedAt: 1796500000000, expiresAt: 1796600000000, startedBy: 'owner' }
  assert.deepEqual(deserializeRpgEventRow(serializeRpgEventRow('giant_fish', evInput, now)), evInput)
})

test('full V1 -> V2 self-migrating cutover preserves 100% data parity, cleans legacy keys, and syncs deletes', async () => {
  const { tables, attachToAdapter } = createInMemorySupabaseBackend()
  const hugeBank = 86720850464100575370972587600664864192337234029103234686350716242422996373088907842n

  // Seed legacy V1 data (no _schemaVersion yet!)
  tables.users.set('628111@s.whatsapp.net', {
    jid: '628111@s.whatsapp.net',
    phone: '628111',
    name: 'Nelson',
    level: '50',
    role: 'Mythic',
    exp: '12345',
    limit_val: '250',
    balance: '0',
    bank: hugeBank.toString(),
    money: '90000000000000000000',
    registered: true,
    premium: true,
    banned: false,
    rpg: {
      bank: hugeBank.toString(),
      home: { level: 3 },
      pets: { dog: 2 },
      csm: { questDate: '2026-12-06' }
    },
    pasangan: ['628222@s.whatsapp.net'],
    raw_data: { warn: 1, bankTier: 5, kartuBeku: false },
    updated_at: '2026-12-06T12:00:00.000Z'
  })
  tables.chats.set('120363000@g.us', {
    jid: '120363000@g.us',
    name: null,
    welcome: true,
    leave: false,
    antilink: true,
    antispam: false,
    antitoxic: true,
    is_banned: false,
    raw_data: { onlyadmin: true },
    updated_at: '2026-12-06T12:00:00.000Z'
  })
  tables.bot_metadata.set('taxSystem', {
    key: 'taxSystem',
    data: {
      config: { enabled: true },
      nextTaxId: 9,
      taxpayers: {
        '628111@s.whatsapp.net': { taxId: 'T-1', bills: [{ due: 1000 }], payments: [], snapshots: [] }
      }
    }
  })
  tables.bot_metadata.set('lids', { key: 'lids', data: { '999@lid': '628111@s.whatsapp.net' } })
  tables.bot_metadata.set('guilds', { key: 'guilds', data: { Twīly: { name: 'Twīly', leader: '628111@s.whatsapp.net', level: 5, exp: 200, members: ['628111@s.whatsapp.net'], buffLuck: 2 } } })
  tables.bot_metadata.set('couples', { key: 'couples', data: { '628111@s.whatsapp.net': { charId: 77, charName: 'Alya', isHusbu: false, image: 'https://x/1.png' } } })
  tables.bot_metadata.set('crime', { key: 'crime', data: { '628111@s.whatsapp.net': { total: 4, ditangkap: 1, kabur: 2, pardonedScore: 0, copet: 1 } } })
  tables.bot_metadata.set('aiSessions', { key: 'aiSessions', data: { '628111@s.whatsapp.net': { lastActivity: 1796560000000, summary: { mood: 'happy' }, messages: [{ role: 'user', text: 'yo' }] } } })
  tables.bot_metadata.set('stats', { key: 'stats', data: { 'menu.js': { total: 100, success: 99, last: 1796560000000, lastSuccess: 1796559000000 } } })
  tables.bot_metadata.set('totalchat', { key: 'totalchat', data: { '120363000@g.us': { '628111@s.whatsapp.net': 88 } } })
  tables.bot_metadata.set('rpgEvents', { key: 'rpgEvents', data: { giant_fish: { startedAt: 1796500000000, expiresAt: 1796600000000, startedBy: 'owner' } } })
  tables.bot_metadata.set('settings', { key: 'settings', data: { bot: { self: false } } })

  // Boot 1: Pre-cutover V1 read → automatic cutover write
  const adapter1 = new SupabaseRelationalAdapter({ url: 'https://example.supabase.co', key: 'sb_secret_test' })
  attachToAdapter(adapter1)

  const v1Data = await adapter1.read()
  assert.equal(adapter1._needsV2Cutover, true)
  assert.equal(v1Data.users['628111@s.whatsapp.net'].bank, hugeBank)
  assert.equal(v1Data.users['628111@s.whatsapp.net'].rpg.bank, hugeBank)

  await adapter1.write(v1Data)

  // Verify V2 cutover state in database
  assert.equal(adapter1._needsV2Cutover, false)
  assert.equal(adapter1._v2Active, true)
  assert.equal(tables.bot_metadata.get(SCHEMA_VERSION_KEY)?.data?.version, CURRENT_SCHEMA_VERSION)
  for (const legacyKey of NORMALIZED_META_KEYS) {
    assert.equal(tables.bot_metadata.has(legacyKey), false, `legacy key ${legacyKey} should be cleaned`)
  }
  assert.equal(Object.hasOwn(tables.bot_metadata.get('taxSystem').data, 'taxpayers'), false, 'taxpayers should be split out of bot_metadata.taxSystem')
  assert.equal(tables.taxpayers.size, 1)
  assert.equal(tables.user_rpg.size, 1)
  assert.deepEqual(tables.users.get('628111@s.whatsapp.net').rpg, {})
  assert.equal(tables.chats.get('120363000@g.us').chat_type, 'group')

  // Boot 2: Fresh V2 adapter reads from the 13 normalized tables and matches V1 100%!
  const adapter2 = new SupabaseRelationalAdapter({ url: 'https://example.supabase.co', key: 'sb_secret_test' })
  attachToAdapter(adapter2)

  const v2Data = await adapter2.read()
  assert.equal(adapter2._v2Active, true)
  assert.equal(Object.hasOwn(v2Data, SCHEMA_VERSION_KEY), false, '_schemaVersion must not leak into global.db.data')
  assert.deepEqual(v2Data, v1Data)

  // Mutate: delete guild & couple, update 1 taxpayer, verify delete-sync prevents zombie resurrection
  delete v2Data.guilds.Twīly
  delete v2Data.couples['628111@s.whatsapp.net']
  v2Data.taxSystem.taxpayers['628111@s.whatsapp.net'].payments.push({ paid: 1000 })
  await adapter2.write(v2Data)

  assert.equal(tables.guilds.size, 0)
  assert.equal(tables.couples.size, 0)
  assert.equal(tables.taxpayers.get('628111@s.whatsapp.net').payments.length, 1)

  // Boot 3: Verify deleted guild/couple stay deleted after restart!
  const adapter3 = new SupabaseRelationalAdapter({ url: 'https://example.supabase.co', key: 'sb_secret_test' })
  attachToAdapter(adapter3)
  const v3Data = await adapter3.read()
  assert.deepEqual(v3Data.guilds, {})
  assert.deepEqual(v3Data.couples, {})
  assert.equal(v3Data.taxSystem.taxpayers['628111@s.whatsapp.net'].payments.length, 1)
})

test('cutover aborts cleanly without touching legacy keys if any Stage 1 table fails', async () => {
  const { tables, attachToAdapter } = createInMemorySupabaseBackend()
  tables.bot_metadata.set('guilds', { key: 'guilds', data: { TestGuild: { name: 'TestGuild', level: 1 } } })

  const adapter = new SupabaseRelationalAdapter({ url: 'https://example.supabase.co', key: 'sb_secret_test' })
  attachToAdapter(adapter)

  const data = await adapter.read()
  assert.equal(adapter._needsV2Cutover, true)

  const origUpsert = adapter._batchUpsert
  adapter._batchUpsert = async (table, rows) => {
    if (table === 'guilds') throw new Error('Simulated network failure')
    return origUpsert(table, rows)
  }

  await assert.rejects(() => adapter.write(data), /Cutover V2 ditunda/)
  assert.equal(adapter._needsV2Cutover, true)
  assert.equal(tables.bot_metadata.has(SCHEMA_VERSION_KEY), false)
  assert.equal(tables.bot_metadata.has('guilds'), true)
})

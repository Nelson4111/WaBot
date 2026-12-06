import chalk from 'chalk'
import fs from 'fs'
import path from 'path'
import { linkBankProperties } from './waifuHelper.js'
import { parseRpgMoneyAmount } from './rpgMoney.js'

const NUMERIC_OVERFLOW_KEY = '__supabaseNumericOverflow'
export const SCHEMA_VERSION_KEY = '_schemaVersion'
export const CURRENT_SCHEMA_VERSION = 2

export const NORMALIZED_META_KEYS = new Set([
    'lids',
    'guilds',
    'couples',
    'crime',
    'aiSessions',
    'stats',
    'totalchat',
    'rpgEvents'
])

export const NORMALIZED_TABLE_LIST = [
    'user_rpg',
    'taxpayers',
    'lid_mappings',
    'guilds',
    'couples',
    'crime_records',
    'ai_sessions',
    'command_stats',
    'group_chat_counts',
    'rpg_events'
]

const USER_RPG_PROMOTED = [
    ['home', 'home'],
    ['fishDetails', 'fish_details'],
    ['gacha', 'gacha'],
    ['performance', 'performance'],
    ['jobProgress', 'job_progress'],
    ['pokemonBattleStats', 'pokemon_battle_stats'],
    ['pokemonCreatures', 'pokemon_creatures'],
    ['inventory', 'inventory'],
    ['ikan', 'ikan'],
    ['pets', 'pets'],
    ['kids', 'kids'],
    ['riwayat', 'riwayat'],
    ['casinoStats', 'casino_stats']
]

const USER_RPG_SELECT = [
    'jid',
    'bank_text:bank::text',
    ...USER_RPG_PROMOTED.map(([, col]) => `${col}_text:${col}::text`),
    'raw_rpg_text:raw_rpg::text',
    'updated_at'
].join(',')

const TAXPAYERS_SELECT = 'jid,tax_id,bills_text:bills::text,payments_text:payments::text,snapshots_text:snapshots::text,raw_data_text:raw_data::text,updated_at'
const GUILDS_SELECT = 'guild_key,name,leader,level_text:level::text,exp_text:exp::text,members_text:members::text,storage_text:storage::text,contribution_text:contribution::text,pending_loot_text:pending_loot::text,raw_data_text:raw_data::text,updated_at'
const COUPLES_SELECT = 'jid,char_id_text:char_id::text,char_name,is_husbu,image,raw_data_text:raw_data::text,updated_at'
const CRIME_SELECT = 'jid,total_text:total::text,ditangkap_text:ditangkap::text,kabur_text:kabur::text,pardoned_score_text:pardoned_score::text,raw_data_text:raw_data::text,updated_at'
const AI_SESSIONS_SELECT = 'jid,last_activity_text:last_activity::text,message_count,summary_text:summary::text,messages_text:messages::text,raw_data_text:raw_data::text,updated_at'
const COMMAND_STATS_SELECT = 'plugin,total_text:total::text,success_text:success::text,last_used_text:last_used::text,last_success_text:last_success::text,raw_data_text:raw_data::text,updated_at'
const GROUP_CHAT_COUNTS_SELECT = 'group_jid,member_count,total_messages_text:total_messages::text,members_text:members::text,updated_at'
const RPG_EVENTS_SELECT = 'event_key,started_at_text:started_at::text,expires_at_text:expires_at::text,started_by,raw_data_text:raw_data::text,updated_at'
const BOT_METADATA_SELECT = 'key,data_text:data::text,updated_at'

const MAX_PG_BIGINT = 9223372036854775807n
const MIN_PG_BIGINT = -9223372036854775808n

export function detectChatType(jid = '') {
    const str = String(jid || '')
    if (str.endsWith('@g.us')) return 'group'
    if (str.endsWith('@s.whatsapp.net')) return 'dm'
    if (str.endsWith('@lid')) return 'lid'
    if (str.endsWith('@newsletter')) return 'newsletter'
    if (str.endsWith('@broadcast')) return 'broadcast'
    return 'other'
}

function toNumericText(value, column) {
    if (value === null || value === undefined || value === '') return '0'
    if (typeof value === 'bigint') return value.toString()
    if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed.startsWith('__RPG_BIGINT__:')) {
            const raw = trimmed.slice(16)
            if (/^-?\d+$/.test(raw)) return raw
        }
        if (/^-?\d+$/.test(trimmed)) return trimmed
        const parsed = parseRpgMoneyAmount(trimmed)
        if (parsed !== null && parsed !== undefined) {
            return typeof parsed === 'bigint' ? parsed.toString() : String(Math.floor(parsed))
        }
        console.warn(chalk.yellow(`[Supabase Relational] Peringatan: users.${column} bernilai tidak valid ("${value}"), fallback ke '0'`))
        return '0'
    }
    const numeric = Number(value) || 0
    if (!Number.isFinite(numeric)) {
        console.warn(chalk.yellow(`[Supabase Relational] Peringatan: users.${column} non-finite ("${value}"), fallback ke '0'`))
        return '0'
    }
    if (Number.isSafeInteger(numeric)) {
        return String(Math.trunc(numeric))
    }
    try {
        return BigInt(Math.trunc(numeric)).toString()
    } catch {
        return String(Math.trunc(numeric))
    }
}

function fromNumericText(value) {
    if (value === null || value === undefined || value === '') return 0
    let text = String(value).trim()
    if (text.startsWith('__RPG_BIGINT__:')) {
        text = text.slice(16)
    }
    if (!/^-?\d+$/.test(text)) {
        const parsed = parseRpgMoneyAmount(text)
        if (parsed !== null && parsed !== undefined) return parsed
        console.warn(chalk.yellow(`[Supabase Relational] Peringatan: Nilai Supabase numeric tidak valid ("${text}"), fallback ke 0`))
        return 0
    }
    const integer = BigInt(text)
    return integer <= BigInt(Number.MAX_SAFE_INTEGER) && integer >= BigInt(Number.MIN_SAFE_INTEGER)
        ? Number(integer)
        : integer
}

function toSafeBigIntColumn(value) {
    if (typeof value === 'bigint') {
        return value >= MIN_PG_BIGINT && value <= MAX_PG_BIGINT ? value.toString() : null
    }
    if (typeof value === 'number' && Number.isInteger(value) && Number.isSafeInteger(value)) {
        return value
    }
    return null
}

function toSafeNumericColumn(value) {
    if (typeof value === 'bigint') return value.toString()
    if (typeof value === 'number' && Number.isFinite(value)) return value
    return null
}

function fromOptionalNumeric(value) {
    if (value === null || value === undefined) return undefined
    const text = String(value).trim()
    if (!text) return undefined
    if (/^-?\d+$/.test(text)) return fromNumericText(text)
    const num = Number(text)
    return Number.isFinite(num) ? num : undefined
}

function jsonSafeReplacer(_key, value) {
    return typeof value === 'bigint' ? value.toString() : value
}

export function parseJsonPreservingLargeIntegers(text) {
    let json = ''
    let index = 0
    while (index < text.length) {
        if (text[index] === '"') {
            const start = index++
            while (index < text.length) {
                if (text[index] === '\\') {
                    index += 2
                    continue
                }
                if (text[index++] === '"') break
            }
            json += text.slice(start, index)
            continue
        }

        if (text[index] === '-' || /\d/.test(text[index])) {
            const match = text.slice(index).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/)
            if (match) {
                const token = match[0]
                const isLargeInteger = /^-?\d+$/.test(token) &&
                    (BigInt(token) > BigInt(Number.MAX_SAFE_INTEGER) ||
                        BigInt(token) < BigInt(Number.MIN_SAFE_INTEGER))
                if (isLargeInteger) {
                    json += JSON.stringify(token)
                } else {
                    json += token
                }
                index += token.length
                continue
            }
        }

        json += text[index++]
    }
    return JSON.parse(json)
}

function parseJsonField(val) {
    if (val === null || val === undefined) return val
    if (typeof val === 'string') return parseJsonPreservingLargeIntegers(val)
    return val
}

function hashValue(val) {
    try {
        return JSON.stringify(val, jsonSafeReplacer)
    } catch {
        return Math.random().toString()
    }
}

function formatPostgrestInList(keys) {
    return keys
        .map(k => `"${String(k).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
        .join(',')
}

// ─── Domain Serializers & Deserializers (100% Lossless Round-Trip) ───────────

export function serializeUserRpgRow(jid, rpgObj, bankText, nowIso) {
    const rawRpg = rpgObj && typeof rpgObj === 'object' ? { ...rpgObj } : {}
    delete rawRpg.bank

    const row = {
        jid,
        bank: bankText
    }

    for (const [jsKey, col] of USER_RPG_PROMOTED) {
        if (Object.prototype.hasOwnProperty.call(rawRpg, jsKey) && rawRpg[jsKey] !== undefined && rawRpg[jsKey] !== null) {
            row[col] = rawRpg[jsKey]
            delete rawRpg[jsKey]
        } else {
            row[col] = null
        }
    }

    row.raw_rpg = rawRpg
    row.updated_at = nowIso
    return row
}

export function deserializeUserRpgRow(row) {
    const rawParsed = parseJsonField(row.raw_rpg_text !== undefined ? row.raw_rpg_text : row.raw_rpg)
    const rpgData = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}

    for (const [jsKey, col] of USER_RPG_PROMOTED) {
        const colVal = row[`${col}_text`] !== undefined ? row[`${col}_text`] : row[col]
        if (colVal !== null && colVal !== undefined) {
            rpgData[jsKey] = parseJsonField(colVal)
        }
    }

    const bankRaw = row.bank_text !== undefined ? row.bank_text : row.bank
    if (bankRaw !== null && bankRaw !== undefined) {
        rpgData.bank = fromNumericText(bankRaw)
    }

    return rpgData
}

export function serializeTaxpayerRow(jid, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    let taxId = null
    if (typeof raw.taxId === 'string') {
        taxId = raw.taxId
        delete raw.taxId
    }
    const promoteJson = (k) => {
        if (Object.prototype.hasOwnProperty.call(raw, k) && raw[k] !== undefined && raw[k] !== null) {
            const v = raw[k]
            delete raw[k]
            return v
        }
        return null
    }
    return {
        jid,
        tax_id: taxId,
        bills: promoteJson('bills'),
        payments: promoteJson('payments'),
        snapshots: promoteJson('snapshots'),
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeTaxpayerRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    if (row.tax_id !== null && row.tax_id !== undefined) obj.taxId = row.tax_id
    for (const key of ['bills', 'payments', 'snapshots']) {
        const colVal = row[`${key}_text`] !== undefined ? row[`${key}_text`] : row[key]
        if (colVal !== null && colVal !== undefined) {
            obj[key] = parseJsonField(colVal)
        }
    }
    return obj
}

export function serializeGuildRow(guildKey, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    let name = null
    if (typeof raw.name === 'string') { name = raw.name; delete raw.name }
    let leader = null
    if (typeof raw.leader === 'string') { leader = raw.leader; delete raw.leader }
    let level = toSafeNumericColumn(raw.level)
    if (level !== null) delete raw.level
    let exp = toSafeNumericColumn(raw.exp)
    if (exp !== null) delete raw.exp

    const promoteJson = (k) => {
        if (Object.prototype.hasOwnProperty.call(raw, k) && raw[k] !== undefined && raw[k] !== null) {
            const v = raw[k]
            delete raw[k]
            return v
        }
        return null
    }

    return {
        guild_key: guildKey,
        name,
        leader,
        level,
        exp,
        members: promoteJson('members'),
        storage: promoteJson('storage'),
        contribution: promoteJson('contribution'),
        pending_loot: promoteJson('pendingLoot'),
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeGuildRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    if (row.name !== null && row.name !== undefined) obj.name = row.name
    if (row.leader !== null && row.leader !== undefined) obj.leader = row.leader
    const level = fromOptionalNumeric(row.level_text !== undefined ? row.level_text : row.level)
    if (level !== undefined) obj.level = level
    const exp = fromOptionalNumeric(row.exp_text !== undefined ? row.exp_text : row.exp)
    if (exp !== undefined) obj.exp = exp

    for (const [jsKey, col] of [['members', 'members'], ['storage', 'storage'], ['contribution', 'contribution'], ['pendingLoot', 'pending_loot']]) {
        const colVal = row[`${col}_text`] !== undefined ? row[`${col}_text`] : row[col]
        if (colVal !== null && colVal !== undefined) {
            obj[jsKey] = parseJsonField(colVal)
        }
    }
    return obj
}

export function serializeCoupleRow(jid, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    const charId = toSafeBigIntColumn(raw.charId)
    if (charId !== null) delete raw.charId
    let charName = null
    if (typeof raw.charName === 'string') { charName = raw.charName; delete raw.charName }
    let isHusbu = null
    if (typeof raw.isHusbu === 'boolean') { isHusbu = raw.isHusbu; delete raw.isHusbu }
    let image = null
    if (typeof raw.image === 'string') { image = raw.image; delete raw.image }

    return {
        jid,
        char_id: charId,
        char_name: charName,
        is_husbu: isHusbu,
        image,
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeCoupleRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    const charId = fromOptionalNumeric(row.char_id_text !== undefined ? row.char_id_text : row.char_id)
    if (charId !== undefined) obj.charId = charId
    if (row.char_name !== null && row.char_name !== undefined) obj.charName = row.char_name
    if (row.is_husbu !== null && row.is_husbu !== undefined) obj.isHusbu = Boolean(row.is_husbu)
    if (row.image !== null && row.image !== undefined) obj.image = row.image
    return obj
}

export function serializeCrimeRow(jid, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    const promoteNum = (k) => {
        const val = toSafeNumericColumn(raw[k])
        if (val !== null) delete raw[k]
        return val
    }
    return {
        jid,
        total: promoteNum('total'),
        ditangkap: promoteNum('ditangkap'),
        kabur: promoteNum('kabur'),
        pardoned_score: promoteNum('pardonedScore'),
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeCrimeRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    for (const [jsKey, col] of [['total', 'total'], ['ditangkap', 'ditangkap'], ['kabur', 'kabur'], ['pardonedScore', 'pardoned_score']]) {
        const val = fromOptionalNumeric(row[`${col}_text`] !== undefined ? row[`${col}_text`] : row[col])
        if (val !== undefined) obj[jsKey] = val
    }
    return obj
}

export function serializeAiSessionRow(jid, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    const lastActivity = toSafeBigIntColumn(raw.lastActivity)
    if (lastActivity !== null) delete raw.lastActivity

    let summary = null
    if (Object.prototype.hasOwnProperty.call(raw, 'summary') && raw.summary !== undefined && raw.summary !== null) {
        summary = raw.summary
        delete raw.summary
    }
    let messages = null
    if (Object.prototype.hasOwnProperty.call(raw, 'messages') && raw.messages !== undefined && raw.messages !== null) {
        messages = raw.messages
        delete raw.messages
    }

    return {
        jid,
        last_activity: lastActivity,
        message_count: Array.isArray(messages) ? messages.length : 0,
        summary,
        messages,
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeAiSessionRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    const lastActivity = fromOptionalNumeric(row.last_activity_text !== undefined ? row.last_activity_text : row.last_activity)
    if (lastActivity !== undefined) obj.lastActivity = lastActivity
    const summaryVal = row.summary_text !== undefined ? row.summary_text : row.summary
    if (summaryVal !== null && summaryVal !== undefined) obj.summary = parseJsonField(summaryVal)
    const messagesVal = row.messages_text !== undefined ? row.messages_text : row.messages
    if (messagesVal !== null && messagesVal !== undefined) obj.messages = parseJsonField(messagesVal)
    return obj
}

export function serializeCommandStatRow(plugin, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    const promoteBigInt = (k) => {
        const val = toSafeBigIntColumn(raw[k])
        if (val !== null) delete raw[k]
        return val
    }
    return {
        plugin,
        total: promoteBigInt('total'),
        success: promoteBigInt('success'),
        last_used: promoteBigInt('last'),
        last_success: promoteBigInt('lastSuccess'),
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeCommandStatRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    for (const [jsKey, col] of [['total', 'total'], ['success', 'success'], ['last', 'last_used'], ['lastSuccess', 'last_success']]) {
        const val = fromOptionalNumeric(row[`${col}_text`] !== undefined ? row[`${col}_text`] : row[col])
        if (val !== undefined) obj[jsKey] = val
    }
    return obj
}

export function serializeGroupChatCountRow(groupJid, obj, nowIso) {
    const members = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {}
    const entries = Object.values(members)
    let totalMessages = 0n
    for (const v of entries) {
        if (typeof v === 'bigint') totalMessages += v
        else if (typeof v === 'number' && Number.isFinite(v)) totalMessages += BigInt(Math.trunc(v))
    }
    return {
        group_jid: groupJid,
        member_count: entries.length,
        total_messages: totalMessages <= MAX_PG_BIGINT ? totalMessages.toString() : MAX_PG_BIGINT.toString(),
        members,
        updated_at: nowIso
    }
}

export function deserializeGroupChatCountRow(row) {
    const membersVal = row.members_text !== undefined ? row.members_text : row.members
    const parsed = parseJsonField(membersVal)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

export function serializeRpgEventRow(eventKey, obj, nowIso) {
    const raw = obj && typeof obj === 'object' ? { ...obj } : {}
    const startedAt = toSafeBigIntColumn(raw.startedAt)
    if (startedAt !== null) delete raw.startedAt
    const expiresAt = toSafeBigIntColumn(raw.expiresAt)
    if (expiresAt !== null) delete raw.expiresAt
    let startedBy = null
    if (typeof raw.startedBy === 'string') {
        startedBy = raw.startedBy
        delete raw.startedBy
    }
    return {
        event_key: eventKey,
        started_at: startedAt,
        expires_at: expiresAt,
        started_by: startedBy,
        raw_data: raw,
        updated_at: nowIso
    }
}

export function deserializeRpgEventRow(row) {
    const rawParsed = parseJsonField(row.raw_data_text !== undefined ? row.raw_data_text : row.raw_data)
    const obj = rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed) ? { ...rawParsed } : {}
    const startedAt = fromOptionalNumeric(row.started_at_text !== undefined ? row.started_at_text : row.started_at)
    if (startedAt !== undefined) obj.startedAt = startedAt
    const expiresAt = fromOptionalNumeric(row.expires_at_text !== undefined ? row.expires_at_text : row.expires_at)
    if (expiresAt !== undefined) obj.expiresAt = expiresAt
    if (row.started_by !== null && row.started_by !== undefined) obj.startedBy = row.started_by
    return obj
}

class SupabaseRelationalAdapter {
    /**
     * Create Supabase Relational LowDB Adapter (V2 Normalized Multi-Table)
     * @param {Object} options
     * @param {string} options.url - Supabase Project URL
     * @param {string} options.key - Supabase Service Role / Secret Key
     * @param {string} [options.fallbackFile='database.json'] - Local fallback file path
     */
    constructor({ url, key, fallbackFile = 'database.json' } = {}) {
        if (!url || !key) {
            throw new Error('[SupabaseRelationalAdapter] URL dan Key wajib diisi!')
        }
        this.url = url.replace(/\/+$/, '')
        this.key = key
        this.fallbackFile = fallbackFile ? path.resolve(fallbackFile) : path.resolve('database.json')
        this.backupDir = path.resolve('database_backup')
        this._isWriting = false
        this._pendingData = null
        this._pendingForce = false
        this._writePromise = null
        this._cloudSyncTimer = null
        this._pendingBackupData = null
        this._backupTimer = null
        this._isSavingBackup = false
        this.isConnected = true
        this._v2Active = false
        this._needsV2Cutover = false
        this._knownUserJids = new Set()
        this._knownChatJids = new Set()
        this._userFingerprints = new Map()
        this._chatFingerprints = new Map()
        this._metaFingerprints = new Map()
        this._tableFingerprints = new Map()
        this._tableKnownKeys = new Map()

        // Pastikan backup lokal yang tertunda langsung di-flush secara sinkron saat proses berhenti / restart
        const flushOnExit = () => {
            if (this._pendingBackupData) {
                const dataToFlush = this._pendingBackupData
                this._pendingBackupData = null
                this._saveLocalBackupSync(dataToFlush)
            }
        }
        process.once('exit', flushOnExit)
    }

    _getTableFingerprints(table) {
        let map = this._tableFingerprints.get(table)
        if (!map) {
            map = new Map()
            this._tableFingerprints.set(table, map)
        }
        return map
    }

    _getTableKnownKeys(table) {
        let set = this._tableKnownKeys.get(table)
        if (!set) {
            set = new Set()
            this._tableKnownKeys.set(table, set)
        }
        return set
    }

    _hashUserRow(r) {
        return hashValue([
            r.name, r.level, r.role, r.exp, r.limit_val, r.balance, r.bank, r.money,
            r.registered, r.premium, r.banned, r.rpg, r.pasangan, r.raw_data
        ])
    }

    _hashChatRow(r) {
        return hashValue([
            r.chat_type, r.name, r.welcome, r.leave, r.antilink, r.antispam, r.antitoxic, r.is_banned, r.raw_data
        ])
    }

    _hashMetaRow(data) {
        return hashValue(data ?? {})
    }

    _hashNormalizedRow(row) {
        const { updated_at: _ts, ...stableFields } = row
        return hashValue(stableFields)
    }

    /**
     * Helper fetch dengan otentikasi Supabase
     */
    async _fetch(endpoint, options = {}, retries = 3) {
        const url = endpoint.startsWith('http') ? endpoint : `${this.url}/rest/v1/${endpoint}`
        let lastError = null

        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                const res = await fetch(url, {
                    ...options,
                    headers: {
                        'apikey': this.key,
                        'Authorization': `Bearer ${this.key}`,
                        'Accept': 'application/json',
                        ...(options.headers || {})
                    },
                    signal: AbortSignal.timeout(30000)
                })

                if (res.ok) return res

                const errText = await res.text().catch(() => '')
                if ((res.status === 401 && errText.includes('JWT')) || res.status === 429 || res.status >= 500) {
                    if (attempt < retries) {
                        await new Promise(r => setTimeout(r, 600 * attempt))
                        continue
                    }
                }

                throw new Error(`Supabase HTTP ${res.status}: ${errText}`)
            } catch (err) {
                lastError = err
                if (attempt < retries && !err.message.startsWith('Supabase HTTP 404')) {
                    await new Promise(r => setTimeout(r, 600 * attempt))
                    continue
                }
                throw err
            }
        }
        throw lastError
    }

    /**
     * Membaca seluruh baris dari tabel dengan paginasi otomatis
     */
    async _fetchAll(table, select = '*') {
        let allRows = []
        let offset = 0
        const limit = 1000

        while (true) {
            const res = await this._fetch(`${table}?select=${encodeURIComponent(select)}&limit=${limit}&offset=${offset}`, {
                method: 'GET'
            })
            const rows = await res.json()
            if (!Array.isArray(rows) || rows.length === 0) break
            allRows.push(...rows)
            if (rows.length < limit) break
            offset += limit
        }
        return allRows
    }

    /**
     * Fetch opsional untuk tabel V2 (aman bila tabel belum tersedia di mock/lingkungan lama)
     */
    async _fetchAllOptional(table, select = '*') {
        try {
            const rows = await this._fetchAll(table, select)
            return Array.isArray(rows) ? rows : []
        } catch (err) {
            if (err?.message?.includes('HTTP 404') || err?.message?.includes('42P01')) {
                return null
            }
            throw err
        }
    }

    /**
     * Membaca cadangan lokal jika Supabase cloud tidak dapat dihubungi
     */
    _readFallback() {
        try {
            if (this.fallbackFile && fs.existsSync(this.fallbackFile)) {
                console.log(chalk.cyan(`📂 [Supabase Local Fallback] Memuat data dari cache lokal: ${this.fallbackFile}`))
                const content = fs.readFileSync(this.fallbackFile, 'utf-8')
                return JSON.parse(content)
            }
            const backupFile = path.join(this.backupDir, 'database.json')
            if (fs.existsSync(backupFile)) {
                console.log(chalk.cyan(`📂 [Supabase Local Fallback] Memuat data dari cadangan backup: ${backupFile}`))
                const content = fs.readFileSync(backupFile, 'utf-8')
                return JSON.parse(content)
            }
        } catch (e) {
            console.error(chalk.red('[Supabase Local Fallback Read Error]:'), e.message)
        }
        return null
    }

    /**
     * Menyimpan cadangan lokal secara sinkron (digunakan saat startup read() & process exit hook)
     */
    _saveLocalBackupSync(data) {
        try {
            if (!data || typeof data !== 'object') return
            if (data.users && typeof data.users === 'object') {
                for (const u of Object.values(data.users)) {
                    if (u?.rpg?.csm && typeof u.rpg.csm === 'object' && typeof u.rpg.csm.questDate !== 'string') {
                        u.rpg.csm.questDate = ''
                    }
                }
            }
            const str = JSON.stringify(data, jsonSafeReplacer, 2)
            if (this.fallbackFile) {
                const dir = path.dirname(this.fallbackFile)
                if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
                const tmpFile = `${this.fallbackFile}.tmp`
                fs.writeFileSync(tmpFile, str)
                try {
                    fs.renameSync(tmpFile, this.fallbackFile)
                } catch {
                    fs.writeFileSync(this.fallbackFile, str)
                }
            }
            if (this.backupDir) {
                if (!fs.existsSync(this.backupDir)) fs.mkdirSync(this.backupDir, { recursive: true })
                const backupFile = path.join(this.backupDir, 'database.json')
                const tmpBackup = `${backupFile}.tmp`
                fs.writeFileSync(tmpBackup, str)
                try {
                    fs.renameSync(tmpBackup, backupFile)
                } catch {
                    fs.writeFileSync(backupFile, str)
                }
            }
        } catch (errLocal) {
            console.error(chalk.yellow('[Supabase Local Backup Sync Error]:'), errLocal?.message || errLocal)
        }
    }

    /**
     * Menyimpan cadangan lokal secara asinkron & debounced (non-blocking) agar respon antar grup tetap instan
     */
    _saveLocalBackup(data) {
        if (!data || typeof data !== 'object') return
        this._pendingBackupData = data
        if (this._backupTimer) return

        this._backupTimer = setTimeout(() => {
            this._backupTimer = null
            this._flushLocalBackupAsync().catch(err => {
                console.error(chalk.yellow('[Supabase Local Backup Async Error]:'), err?.message || err)
            })
        }, 3500)
        if (this._backupTimer.unref) this._backupTimer.unref()
    }

    async _flushLocalBackupAsync() {
        if (this._isSavingBackup || !this._pendingBackupData) return
        this._isSavingBackup = true
        try {
            while (this._pendingBackupData) {
                const data = this._pendingBackupData
                this._pendingBackupData = null
                if (data.users && typeof data.users === 'object') {
                    for (const u of Object.values(data.users)) {
                        if (u?.rpg?.csm && typeof u.rpg.csm === 'object' && typeof u.rpg.csm.questDate !== 'string') {
                            u.rpg.csm.questDate = ''
                        }
                    }
                }
                // Yield ke event loop sebelum & sesudah stringify agar pesan grup lain tidak tertahan
                await new Promise(r => setImmediate(r))
                const str = JSON.stringify(data, jsonSafeReplacer, 2)
                await new Promise(r => setImmediate(r))

                const writeAtomicAsync = async (targetPath) => {
                    const dir = path.dirname(targetPath)
                    await fs.promises.mkdir(dir, { recursive: true })
                    const tmpPath = `${targetPath}.tmp`
                    await fs.promises.writeFile(tmpPath, str, 'utf8')
                    try {
                        await fs.promises.rename(tmpPath, targetPath)
                    } catch {
                        await fs.promises.writeFile(targetPath, str, 'utf8')
                    }
                }

                const tasks = []
                if (this.fallbackFile) tasks.push(writeAtomicAsync(this.fallbackFile))
                if (this.backupDir) tasks.push(writeAtomicAsync(path.join(this.backupDir, 'database.json')))
                await Promise.all(tasks)
            }
        } finally {
            this._isSavingBackup = false
        }
    }

    /**
     * Membaca database relasional V2 dari Supabase dan merakit kembali ke format global.db.data
     * Mendukung dual-read (V1 pre-cutover & V2 normalized) serta cadangan lokal otomatis.
     */
    async read() {
        console.log(chalk.cyan('☁️ [Supabase] Mengambil data relasional V2 (13 tabel terstruktur)...'))

        try {
            const [
                usersRows,
                chatsRows,
                metaRows,
                userRpgRows,
                taxpayerRows,
                lidRows,
                guildRows,
                coupleRows,
                crimeRows,
                aiSessionRows,
                commandStatRows,
                groupChatCountRows,
                rpgEventRows
            ] = await Promise.all([
                this._fetchAll('users', '*,level_text:level::text,exp_text:exp::text,limit_text:limit_val::text,balance_text:balance::text,bank_text:bank::text,money_text:money::text,rpg_text:rpg::text,raw_data_text:raw_data::text'),
                this._fetchAll('chats'),
                this._fetchAll('bot_metadata', BOT_METADATA_SELECT),
                this._fetchAllOptional('user_rpg', USER_RPG_SELECT),
                this._fetchAllOptional('taxpayers', TAXPAYERS_SELECT),
                this._fetchAllOptional('lid_mappings', 'lid,jid,updated_at'),
                this._fetchAllOptional('guilds', GUILDS_SELECT),
                this._fetchAllOptional('couples', COUPLES_SELECT),
                this._fetchAllOptional('crime_records', CRIME_SELECT),
                this._fetchAllOptional('ai_sessions', AI_SESSIONS_SELECT),
                this._fetchAllOptional('command_stats', COMMAND_STATS_SELECT),
                this._fetchAllOptional('group_chat_counts', GROUP_CHAT_COUNTS_SELECT),
                this._fetchAllOptional('rpg_events', RPG_EVENTS_SELECT)
            ])

            this.isConnected = true

            // Reset tracking maps sebelum rebuild
            this._userFingerprints.clear()
            this._chatFingerprints.clear()
            this._metaFingerprints.clear()
            this._tableFingerprints.clear()
            this._tableKnownKeys.clear()

            // Parse bot_metadata rows dan deteksi versi skema V2
            const parsedMeta = new Map()
            for (const row of metaRows) {
                const val = row.data_text !== undefined ? parseJsonField(row.data_text) : row.data
                parsedMeta.set(row.key, val)
            }
            const schemaMeta = parsedMeta.get(SCHEMA_VERSION_KEY)
            const schemaVersion = Number(schemaMeta?.version || 0)
            const v2TablesAvailable = userRpgRows !== null && taxpayerRows !== null && lidRows !== null
            const isV2Active = schemaVersion >= CURRENT_SCHEMA_VERSION && v2TablesAvailable
            this._v2Active = isV2Active

            // Kumpulkan map dari 10 tabel ternormalisasi + catat knownKeys untuk delete-sync aman
            const userRpgMap = new Map()
            if (Array.isArray(userRpgRows)) {
                const known = this._getTableKnownKeys('user_rpg')
                const fps = this._getTableFingerprints('user_rpg')
                for (const row of userRpgRows) {
                    const obj = deserializeUserRpgRow(row)
                    userRpgMap.set(row.jid, obj)
                    known.add(row.jid)
                    if (isV2Active) {
                        const normalized = serializeUserRpgRow(row.jid, obj, toNumericText(obj.bank ?? 0, 'bank'), row.updated_at || '')
                        fps.set(row.jid, this._hashNormalizedRow(normalized))
                    }
                }
            }

            const readNormalizedMap = (tableName, rows, pkCol, deserializeFn, serializeFn) => {
                const map = {}
                if (!Array.isArray(rows)) return map
                const known = this._getTableKnownKeys(tableName)
                const fps = this._getTableFingerprints(tableName)
                for (const row of rows) {
                    const key = row[pkCol]
                    if (key === null || key === undefined) continue
                    const obj = deserializeFn(row)
                    map[key] = obj
                    known.add(key)
                    if (isV2Active) {
                        const normalized = serializeFn(key, obj, row.updated_at || '')
                        fps.set(key, this._hashNormalizedRow(normalized))
                    }
                }
                return map
            }

            const taxpayersMap = readNormalizedMap('taxpayers', taxpayerRows, 'jid', deserializeTaxpayerRow, serializeTaxpayerRow)
            const lidsMap = readNormalizedMap(
                'lid_mappings',
                lidRows,
                'lid',
                row => row.jid,
                (lid, jid, ts) => ({ lid, jid, updated_at: ts })
            )
            const guildsMap = readNormalizedMap('guilds', guildRows, 'guild_key', deserializeGuildRow, serializeGuildRow)
            const couplesMap = readNormalizedMap('couples', coupleRows, 'jid', deserializeCoupleRow, serializeCoupleRow)
            const crimeMap = readNormalizedMap('crime_records', crimeRows, 'jid', deserializeCrimeRow, serializeCrimeRow)
            const aiSessionsMap = readNormalizedMap('ai_sessions', aiSessionRows, 'jid', deserializeAiSessionRow, serializeAiSessionRow)
            const commandStatsMap = readNormalizedMap('command_stats', commandStatRows, 'plugin', deserializeCommandStatRow, serializeCommandStatRow)
            const totalchatMap = readNormalizedMap('group_chat_counts', groupChatCountRows, 'group_jid', deserializeGroupChatCountRow, serializeGroupChatCountRow)
            const rpgEventsMap = readNormalizedMap('rpg_events', rpgEventRows, 'event_key', deserializeRpgEventRow, serializeRpgEventRow)

            // 2. Rakit kembali tabel users ke format global.db.data.users
            const users = {}
            let hasLegacyUserRpg = false
            for (const row of usersRows) {
                const rawValue = typeof row.raw_data_text === 'string'
                    ? parseJsonPreservingLargeIntegers(row.raw_data_text)
                    : row.raw_data
                const raw = rawValue && typeof rawValue === 'object' ? rawValue : {}
                const rawUserData = { ...raw }
                delete rawUserData[NUMERIC_OVERFLOW_KEY]

                const legacyRpgValue = typeof row.rpg_text === 'string'
                    ? parseJsonPreservingLargeIntegers(row.rpg_text)
                    : row.rpg
                const legacyRpgObj = legacyRpgValue && typeof legacyRpgValue === 'object' ? legacyRpgValue : (raw.rpg && typeof raw.rpg === 'object' ? raw.rpg : {})
                const legacyHasKeys = Object.keys(legacyRpgObj).length > 0
                if (legacyHasKeys) hasLegacyUserRpg = true

                let rpgData
                if (isV2Active) {
                    rpgData = userRpgMap.has(row.jid)
                        ? userRpgMap.get(row.jid)
                        : (legacyHasKeys ? legacyRpgObj : {})
                } else {
                    // Pre-cutover / legacy mock: prioritaskan legacy users.rpg (data terbaru V1), fallback ke user_rpg jika kosong
                    rpgData = legacyHasKeys
                        ? legacyRpgObj
                        : (userRpgMap.has(row.jid) ? userRpgMap.get(row.jid) : {})
                }

                const bankVal = fromNumericText(row.bank_text ?? row.bank ?? rpgData.bank ?? raw.bank ?? 0)
                const storedLimit = row.limit_text ?? row.limit_val ?? raw.limit ?? 100
                if (rpgData) {
                    rpgData.bank = bankVal
                }

                const userObj = {
                    ...rawUserData,
                    name: row.name || raw.name || 'User',
                    level: Math.floor(Number(row.level_text ?? row.level) || raw.level || 0),
                    role: row.role || raw.role || 'Free user',
                    exp: fromNumericText(row.exp_text ?? row.exp ?? raw.exp ?? 0),
                    balance: fromNumericText(row.balance_text ?? row.balance ?? raw.balance ?? 0),
                    money: fromNumericText(row.money_text ?? row.money ?? raw.money ?? 0),
                    bank: bankVal,
                    limit: fromNumericText(storedLimit),
                    registered: typeof row.registered === 'boolean' ? row.registered : true,
                    premium: typeof row.premium === 'boolean' ? row.premium : false,
                    banned: typeof row.banned === 'boolean' ? row.banned : false,
                    rpg: rpgData,
                    pasangan: Array.isArray(row.pasangan) ? row.pasangan : (Array.isArray(raw.pasangan) ? raw.pasangan : [])
                }
                linkBankProperties(userObj)
                users[row.jid] = userObj

                if (isV2Active) {
                    const fpRow = {
                        ...row,
                        level: toNumericText(userObj.level, 'level'),
                        exp: toNumericText(userObj.exp, 'exp'),
                        limit_val: toNumericText(userObj.limit, 'limit_val'),
                        balance: toNumericText(userObj.balance, 'balance'),
                        bank: toNumericText(userObj.bank, 'bank'),
                        money: toNumericText(userObj.money, 'money'),
                        rpg: {},
                        pasangan: userObj.pasangan,
                        raw_data: rawUserData
                    }
                    this._userFingerprints.set(row.jid, this._hashUserRow(fpRow))
                }
            }
            this._knownUserJids = new Set(Object.keys(users))

            // 3. Rakit kembali tabel chats ke format global.db.data.chats
            const chats = {}
            for (const row of chatsRows) {
                const raw = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {}
                chats[row.jid] = {
                    ...raw,
                    name: row.name || raw.name || '',
                    welcome: typeof row.welcome === 'boolean' ? row.welcome : true,
                    leave: typeof row.leave === 'boolean' ? row.leave : true,
                    antiLink: typeof row.antilink === 'boolean' ? row.antilink : false,
                    antispam: typeof row.antispam === 'boolean' ? row.antispam : false,
                    antiToxic: typeof row.antitoxic === 'boolean' ? row.antitoxic : false,
                    isBanned: typeof row.is_banned === 'boolean' ? row.is_banned : false
                }
                if (isV2Active) {
                    this._chatFingerprints.set(row.jid, this._hashChatRow({
                        ...row,
                        chat_type: row.chat_type || detectChatType(row.jid)
                    }))
                }
            }
            this._knownChatJids = new Set(Object.keys(chats))

            // 4. Rakit kembali root object global.db.data
            const result = {
                users,
                chats,
                stats: {},
                msgs: {},
                sticker: {},
                settings: {}
            }

            for (const [key, val] of parsedMeta.entries()) {
                if (key === SCHEMA_VERSION_KEY) continue
                if (isV2Active && NORMALIZED_META_KEYS.has(key)) continue
                result[key] = val
                if (isV2Active) {
                    this._metaFingerprints.set(key, this._hashMetaRow(val))
                }
            }

            if (isV2Active) {
                result.lids = lidsMap
                result.guilds = guildsMap
                result.couples = couplesMap
                result.crime = crimeMap
                result.aiSessions = aiSessionsMap
                result.stats = commandStatsMap
                result.totalchat = totalchatMap
                result.rpgEvents = rpgEventsMap

                if (result.taxSystem && typeof result.taxSystem === 'object') {
                    result.taxSystem.taxpayers = taxpayersMap
                } else if (Object.keys(taxpayersMap).length > 0) {
                    result.taxSystem = { taxpayers: taxpayersMap }
                }
            } else {
                // Tandai cutover otomatis saat write() pertama jika ini DB V1 asli (bukan mock kosong)
                const hasRealV1Data = v2TablesAvailable && (metaRows.length > 0 || hasLegacyUserRpg)
                this._needsV2Cutover = hasRealV1Data
                if (hasRealV1Data) {
                    console.log(chalk.yellow('🔄 [Supabase V2] Mode transisi aktif: data terbaru dimuat dari V1, cutover otomatis ke 13 tabel akan dijalankan pada save pertama.'))
                }
            }

            console.log(chalk.green(
                `✅ [Supabase ${isV2Active ? 'V2' : 'V1→V2'}] Berhasil memuat: ` +
                `${usersRows.length} users, ${chatsRows.length} chats, ${Object.keys(result.taxSystem?.taxpayers || {}).length} taxpayers, ` +
                `${Object.keys(result.lids || {}).length} lids, ${parsedMeta.size} metadata`
            ))

            this._saveLocalBackup(result)
            return result
        } catch (err) {
            this.isConnected = false
            console.error(chalk.red('❌ [Supabase READ ERROR]: Koneksi gagal atau tabel belum siap.'), err.message)
            const fallback = this._readFallback()
            if (fallback && typeof fallback === 'object') {
                console.log(chalk.yellow('⚠️ [Supabase Fallback] Menggunakan data cadangan lokal agar bot tetap beroperasi normal.'))
                return fallback
            }
            throw err
        }
    }

    /**
     * Batch upsert ke Supabase dengan ukuran chunk agar aman dari HTTP 413 & timeout
     */
    async _batchUpsert(table, rows, chunkSize = 50) {
        if (!rows.length) return
        for (let i = 0; i < rows.length; i += chunkSize) {
            const chunk = rows.slice(i, i + chunkSize)
            await this._fetch(table, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Prefer': 'resolution=merge-duplicates,return=minimal'
                },
                body: JSON.stringify(chunk, jsonSafeReplacer)
            })
        }
    }

    /**
     * Batch delete aman menggunakan PostgREST `in.(...)` dengan fallback per-key
     */
    async _batchDelete(table, pkCol, keys, chunkSize = 40) {
        if (!keys.length) return
        for (let i = 0; i < keys.length; i += chunkSize) {
            const chunk = keys.slice(i, i + chunkSize)
            if (chunk.length === 1) {
                await this._fetch(`${table}?${pkCol}=eq.${encodeURIComponent(chunk[0])}`, {
                    method: 'DELETE'
                })
                continue
            }
            const inExpr = `in.(${formatPostgrestInList(chunk)})`
            try {
                await this._fetch(`${table}?${pkCol}=${encodeURIComponent(inExpr)}`, {
                    method: 'DELETE'
                })
            } catch {
                // Fallback satu per satu bila ada karakter khusus yang ditolak URL batch
                for (const key of chunk) {
                    await this._fetch(`${table}?${pkCol}=eq.${encodeURIComponent(key)}`, {
                        method: 'DELETE'
                    })
                }
            }
        }
    }

    /**
     * Helper sinkronisasi satu tabel ternormalisasi (dirty upsert + safe delete-sync + commit atomik per tabel)
     */
    async _syncNormalizedTable({
        table,
        pkCol,
        sourceMap,
        serializeFn,
        chunkSize = 50,
        force = false,
        guardMassDelete = false,
        allowDelete = true,
        nowIso
    }) {
        if (!sourceMap || typeof sourceMap !== 'object' || Array.isArray(sourceMap)) {
            return { table, upserted: 0, deleted: 0 }
        }

        const fps = this._getTableFingerprints(table)
        const knownKeys = this._getTableKnownKeys(table)
        const payload = []
        const pendingFps = new Map()
        const currentKeys = new Set()

        for (const [key, val] of Object.entries(sourceMap)) {
            if (!key || val === undefined || val === null) continue
            const row = serializeFn(key, val, nowIso)
            if (!row) continue
            currentKeys.add(key)
            const fp = this._hashNormalizedRow(row)
            if (force || fps.get(key) !== fp) {
                payload.push(row)
                pendingFps.set(key, fp)
            }
        }

        const deletedKeys = []
        if (allowDelete && knownKeys.size > 0) {
            for (const oldKey of knownKeys) {
                if (!currentKeys.has(oldKey)) {
                    deletedKeys.push(oldKey)
                }
            }
        }

        if (guardMassDelete && deletedKeys.length > 0 && currentKeys.size === 0 && knownKeys.size > 10) {
            console.warn(chalk.yellow(`⚠️ [Supabase Guard] Melewati penghapusan massal ${deletedKeys.length} baris pada ${table} karena objek sumber kosong.`))
            deletedKeys.length = 0
        }

        if (payload.length > 0) {
            await this._batchUpsert(table, payload, chunkSize)
            for (const [key, fp] of pendingFps) {
                fps.set(key, fp)
                knownKeys.add(key)
            }
        }

        if (deletedKeys.length > 0) {
            await this._batchDelete(table, pkCol, deletedKeys)
            for (const delKey of deletedKeys) {
                fps.delete(delKey)
                knownKeys.delete(delKey)
            }
        }

        return { table, upserted: payload.length, deleted: deletedKeys.length }
    }

    /**
     * Menyimpan seluruh perubahan data ke tabel-tabel relasional V2 di Supabase
     * Dilengkapi antrean non-blocking, sinkronisasi diferensial per baris,
     * proteksi cutover atomik, dan penyimpanan cadangan lokal otomatis.
     * @param {Object} data
     * @param {boolean} [force=false] - Paksa sinkronisasi seluruh baris
     * @returns {Promise<void>}
     */
    async write(data, force = false) {
        if (!data || typeof data !== 'object') return

        this._saveLocalBackup(data)

        this._pendingData = data
        if (force || data._forceFullSync) {
            this._pendingForce = true
            try { delete data._forceFullSync } catch {}
        }

        if (this._isWriting) {
            return this._writePromise
        }

        this._isWriting = true
        this._writePromise = (async () => {
            try {
                while (this._pendingData) {
                    const currentData = this._pendingData
                    const currentForce = this._pendingForce || false
                    this._pendingData = null
                    this._pendingForce = false
                    await this._performWrite(currentData, currentForce)
                }
            } finally {
                this._isWriting = false
                this._writePromise = null
            }
        })()

        return this._writePromise
    }

    /**
     * Eksekusi penyimpanan terstruktur 2-tahap ke Supabase (Normalized tables → Core tables → Cutover cleanup)
     */
    async _performWrite(currentData, force = false) {
        try {
            const nowIso = new Date().toISOString()
            const isCutover = this._needsV2Cutover === true
            const effectiveForce = Boolean(force || isCutover)
            const stageErrors = []

            // ── STAGE 1: Sinkronisasi 10 tabel ternormalisasi terlebih dahulu ──
            const userRpgSource = {}
            const userRpgBankMap = new Map()
            const preparedUsers = []

            if (currentData.users && typeof currentData.users === 'object') {
                let userIdx = 0
                for (const [jid, u] of Object.entries(currentData.users)) {
                    if (!jid || typeof u !== 'object') continue
                    if (++userIdx % 250 === 0) {
                        await new Promise(r => setImmediate(r))
                    }
                    if (u.rpg?.csm && typeof u.rpg.csm === 'object' && typeof u.rpg.csm.questDate !== 'string') {
                        u.rpg.csm.questDate = ''
                    }
                    const {
                        name, level, role, exp, balance, money, bank, limit, registered, premium, banned,
                        rpg, pasangan, [NUMERIC_OVERFLOW_KEY]: _storedOverflow, ...rawRemaining
                    } = u

                    const rpgObj = rpg && typeof rpg === 'object' ? rpg : {}
                    if (rpgObj.csm && typeof rpgObj.csm === 'object' && typeof rpgObj.csm.questDate !== 'string') {
                        rpgObj.csm.questDate = ''
                    }
                    const relationalBank = toNumericText(bank ?? rpgObj.bank ?? 0, 'bank')

                    if (Object.keys(rpgObj).length > 0 || this._getTableKnownKeys('user_rpg').has(jid)) {
                        userRpgSource[jid] = rpgObj
                        userRpgBankMap.set(jid, relationalBank)
                    }

                    const phone = jid.split('@')[0].replace(/\D/g, '')
                    preparedUsers.push({
                        jid,
                        phone,
                        name: String(name || 'User').slice(0, 150),
                        level: toNumericText(level, 'level'),
                        role: String(role || 'Free user').slice(0, 80),
                        exp: toNumericText(exp, 'exp'),
                        limit_val: toNumericText(limit, 'limit_val'),
                        balance: toNumericText(balance, 'balance'),
                        bank: relationalBank,
                        money: toNumericText(money, 'money'),
                        registered: registered === true,
                        premium: premium === true,
                        banned: banned === true,
                        rpg: {},
                        pasangan: Array.isArray(pasangan) ? pasangan : [],
                        raw_data: rawRemaining,
                        updated_at: nowIso
                    })
                }
            }

            const taxSystemObj = currentData.taxSystem && typeof currentData.taxSystem === 'object'
                ? currentData.taxSystem
                : null
            const taxpayersSource = taxSystemObj && taxSystemObj.taxpayers && typeof taxSystemObj.taxpayers === 'object'
                ? taxSystemObj.taxpayers
                : null

            const stage1Specs = [
                {
                    table: 'user_rpg',
                    pkCol: 'jid',
                    sourceMap: Object.keys(userRpgSource).length > 0 || this._getTableKnownKeys('user_rpg').size > 0 ? userRpgSource : null,
                    serializeFn: (jid, rpgObj, ts) => serializeUserRpgRow(jid, rpgObj, userRpgBankMap.get(jid) ?? '0', ts),
                    chunkSize: 40,
                    guardMassDelete: true,
                    allowDelete: false // Delete user_rpg dikontrol bersama proteksi @lid di Stage 4
                },
                {
                    table: 'taxpayers',
                    pkCol: 'jid',
                    sourceMap: taxpayersSource,
                    serializeFn: serializeTaxpayerRow,
                    chunkSize: 40,
                    guardMassDelete: true
                },
                {
                    table: 'lid_mappings',
                    pkCol: 'lid',
                    sourceMap: currentData.lids,
                    serializeFn: (lid, jid, ts) => (typeof jid === 'string' ? { lid, jid, updated_at: ts } : null),
                    chunkSize: 200,
                    guardMassDelete: true
                },
                {
                    table: 'guilds',
                    pkCol: 'guild_key',
                    sourceMap: currentData.guilds,
                    serializeFn: serializeGuildRow,
                    chunkSize: 50
                },
                {
                    table: 'couples',
                    pkCol: 'jid',
                    sourceMap: currentData.couples,
                    serializeFn: serializeCoupleRow,
                    chunkSize: 50
                },
                {
                    table: 'crime_records',
                    pkCol: 'jid',
                    sourceMap: currentData.crime,
                    serializeFn: serializeCrimeRow,
                    chunkSize: 50
                },
                {
                    table: 'ai_sessions',
                    pkCol: 'jid',
                    sourceMap: currentData.aiSessions,
                    serializeFn: serializeAiSessionRow,
                    chunkSize: 30
                },
                {
                    table: 'command_stats',
                    pkCol: 'plugin',
                    sourceMap: currentData.stats,
                    serializeFn: serializeCommandStatRow,
                    chunkSize: 100,
                    guardMassDelete: true
                },
                {
                    table: 'group_chat_counts',
                    pkCol: 'group_jid',
                    sourceMap: currentData.totalchat,
                    serializeFn: serializeGroupChatCountRow,
                    chunkSize: 50
                },
                {
                    table: 'rpg_events',
                    pkCol: 'event_key',
                    sourceMap: currentData.rpgEvents,
                    serializeFn: serializeRpgEventRow,
                    chunkSize: 50
                }
            ]

            const stage1Results = await Promise.allSettled(
                stage1Specs.map(spec => this._syncNormalizedTable({ ...spec, force: effectiveForce, nowIso }))
            )

            let userRpgOk = true
            let allStage1Ok = true
            stage1Results.forEach((res, idx) => {
                if (res.status === 'rejected') {
                    allStage1Ok = false
                    const tbl = stage1Specs[idx].table
                    if (tbl === 'user_rpg') userRpgOk = false
                    stageErrors.push(`${tbl}: ${res.reason?.message || res.reason}`)
                }
            })

            // Saat cutover V1→V2, JANGAN sentuh users.rpg atau bot_metadata jika Stage 1 gagal sebagian
            if (isCutover && !allStage1Ok) {
                throw new Error(`Cutover V2 ditunda karena Stage 1 gagal: ${stageErrors.join(' | ')}`)
            }

            // ── STAGE 2: Sinkronisasi tabel inti (users, chats, bot_metadata slim) ──
            const usersPayload = []
            const pendingUserFps = new Map()
            for (const userRow of preparedUsers) {
                // Jika user_rpg gagal pada write biasa, hindari menimpa users.rpg dengan {}
                if (!userRpgOk) continue
                const fp = this._hashUserRow(userRow)
                if (effectiveForce || this._userFingerprints.get(userRow.jid) !== fp) {
                    usersPayload.push(userRow)
                    pendingUserFps.set(userRow.jid, fp)
                }
            }

            const chatsPayload = []
            const pendingChatFps = new Map()
            if (currentData.chats && typeof currentData.chats === 'object') {
                for (const [jid, c] of Object.entries(currentData.chats)) {
                    if (!jid || typeof c !== 'object') continue
                    const {
                        welcome, leave, antiLink, antispam, antiToxic, isBanned, name,
                        ...rawRemaining
                    } = c

                    const chatRow = {
                        jid,
                        chat_type: detectChatType(jid),
                        name: name ? String(name).slice(0, 200) : null,
                        welcome: welcome !== false,
                        leave: leave !== false,
                        antilink: antiLink === true,
                        antispam: antispam === true,
                        antitoxic: antiToxic === true,
                        is_banned: isBanned === true,
                        raw_data: rawRemaining,
                        updated_at: nowIso
                    }

                    const fp = this._hashChatRow(chatRow)
                    if (effectiveForce || this._chatFingerprints.get(jid) !== fp) {
                        chatsPayload.push(chatRow)
                        pendingChatFps.set(jid, fp)
                    }
                }
            }

            const metaPayload = []
            const pendingMetaFps = new Map()
            for (const [key, val] of Object.entries(currentData)) {
                if (key === 'users' || key === 'chats' || key === SCHEMA_VERSION_KEY) continue
                if (NORMALIZED_META_KEYS.has(key)) continue

                let storedVal = val ?? {}
                if (key === 'taxSystem' && val && typeof val === 'object') {
                    const { taxpayers: _omitted, ...taxCore } = val
                    storedVal = taxCore
                }

                const fp = this._hashMetaRow(storedVal)
                if (effectiveForce || this._metaFingerprints.get(key) !== fp) {
                    metaPayload.push({
                        key,
                        data: storedVal,
                        updated_at: nowIso
                    })
                    pendingMetaFps.set(key, fp)
                }
            }

            if (isCutover) {
                metaPayload.push({
                    key: SCHEMA_VERSION_KEY,
                    data: {
                        version: CURRENT_SCHEMA_VERSION,
                        migratedAt: nowIso,
                        tables: NORMALIZED_TABLE_LIST
                    },
                    updated_at: nowIso
                })
            }

            const stage2Tasks = []
            if (usersPayload.length > 0) {
                stage2Tasks.push({
                    name: 'users',
                    promise: this._batchUpsert('users', usersPayload, 50).then(() => {
                        for (const [jid, fp] of pendingUserFps) this._userFingerprints.set(jid, fp)
                    })
                })
            }
            if (chatsPayload.length > 0) {
                stage2Tasks.push({
                    name: 'chats',
                    promise: this._batchUpsert('chats', chatsPayload, 50).then(() => {
                        for (const [jid, fp] of pendingChatFps) this._chatFingerprints.set(jid, fp)
                    })
                })
            }
            if (metaPayload.length > 0) {
                stage2Tasks.push({
                    name: 'bot_metadata',
                    promise: this._batchUpsert('bot_metadata', metaPayload, 50).then(() => {
                        for (const [key, fp] of pendingMetaFps) this._metaFingerprints.set(key, fp)
                    })
                })
            }

            const stage2Results = await Promise.allSettled(stage2Tasks.map(t => t.promise))
            let allStage2Ok = true
            stage2Results.forEach((res, idx) => {
                if (res.status === 'rejected') {
                    allStage2Ok = false
                    stageErrors.push(`${stage2Tasks[idx].name}: ${res.reason?.message || res.reason}`)
                }
            })

            // ── STAGE 3: Finalisasi cutover V1→V2 (hapus 8 key duplikat lama dari bot_metadata) ──
            if (isCutover && allStage1Ok && allStage2Ok) {
                try {
                    const legacyKeys = [...NORMALIZED_META_KEYS]
                    await this._batchDelete('bot_metadata', 'key', legacyKeys)
                    for (const k of legacyKeys) this._metaFingerprints.delete(k)
                    this._needsV2Cutover = false
                    this._v2Active = true
                    console.log(chalk.green('✅ [Supabase V2] Cutover otomatis ke 13 tabel relasional selesai & key duplikat dibersihkan!'))
                } catch (cleanupErr) {
                    // _schemaVersion=2 sudah tertulis sehingga V2 aktif; cleanup key lama bisa diulang aman
                    this._needsV2Cutover = false
                    this._v2Active = true
                    console.warn(chalk.yellow('[Supabase V2] Cutover aktif, pembersihan key lama tertunda:'), cleanupErr?.message || cleanupErr)
                }
            }

            // ── STAGE 4: Sinkronisasi penghapusan akun @lid yang sudah di-merge ──
            if (this._knownUserJids && this._knownUserJids.size > 0 && currentData.users) {
                const currentUserJids = new Set(Object.keys(currentData.users))
                const deletedLidUsers = []
                for (const jid of this._knownUserJids) {
                    if (!currentUserJids.has(jid) && jid.endsWith('@lid')) {
                        deletedLidUsers.push(jid)
                    }
                }
                if (deletedLidUsers.length > 0) {
                    await this._batchDelete('user_rpg', 'jid', deletedLidUsers).catch(() => {})
                    await this._batchDelete('users', 'jid', deletedLidUsers).catch(() => {})
                    const rpgFps = this._getTableFingerprints('user_rpg')
                    const rpgKnown = this._getTableKnownKeys('user_rpg')
                    for (const delJid of deletedLidUsers) {
                        this._userFingerprints.delete(delJid)
                        rpgFps.delete(delJid)
                        rpgKnown.delete(delJid)
                    }
                }
                this._knownUserJids = currentUserJids
            } else if (currentData.users) {
                this._knownUserJids = new Set(Object.keys(currentData.users))
            }

            if (stageErrors.length > 0) {
                throw new Error(stageErrors.join(' | '))
            }

            this.isConnected = true
        } catch (err) {
            this.isConnected = false
            console.error(chalk.red('[Supabase Relational WRITE ERROR]:'), err?.message || err)
            throw err
        }
    }
}

export default SupabaseRelationalAdapter

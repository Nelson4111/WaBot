import { randomBytes } from 'node:crypto'

const protectedAccountKeys = [
  'id', 'jid', 'phoneNumber', 'name', 'pushName', 'verifiedName',
  'registered', 'regTime', 'age', 'gender', 'isCoOwner', 'isOwner',
  'owner', 'isAdmin', 'admin', 'isBanned', 'banned', 'ban', 'warn', 'banReason',
  'premium', 'isPremium', 'premiumTime', 'premiumUntil', 'afk', 'afkTime',
  'aiMemory', 'settings', 'profile', 'rpgDisabled', 'rpgDisabledAt',
  'rpgDisabledBy', 'rpgFreeze', 'rpgFreezeSelfUseWeek'
]

const rpgDataRootPattern = /^(?:rpg|csm|casino|guild|crime|wanted|penjara|prison|raid|lottery|tax|bank|arena|dungeon|adventure|mount|pet|fish|pokemon|yt|youtube|home|craft|inventory|farming|daily|kabur|visit|talk|breakout|shelter|auction|trade|treasure|shop|storage|vault|skill|quest|market|warehouse|gacha|character|plant|harvest)/i
const excludedRootKeys = new Set([
  'users',
  'rpgAccountBackups',
  'rpgAccountConfirmations',
  'rpgFreezeConfirmations',
  'rpgMaintenance'
])
const collectionKeys = new Set([
  'inventory', 'ikan', 'fish', 'ores', 'items', 'masakan', 'hasilkebun',
  'pets', 'pet', 'pokemon', 'materials', 'equipment'
])

function clone(value) {
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value))
}

export function cloneRpgAccountData(value) {
  return clone(value)
}

function isObject(value) {
  return value !== null && typeof value === 'object'
}

function getAccount(data, jid) {
  return data?.users?.[jid] || null
}

function getAccountByJid(data, jid) {
  const direct = getAccount(data, jid)
  if (direct) return direct
  const resolvedJid = global.lids?.[jid] || global.db?.data?.lids?.[jid]
  if (resolvedJid && resolvedJid !== jid) {
    const resolvedAccount = getAccount(data, resolvedJid)
    if (resolvedAccount) return resolvedAccount
  }
  const digits = String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '')
  if (!digits) return null
  const matchingKey = Object.keys(data?.users || {}).find(key =>
    key.split('@')[0].split(':')[0].replace(/\D/g, '') === digits
  )
  return matchingKey ? data.users[matchingKey] : null
}

export function isRpgAccountDisabled(account) {
  return account?.rpgDisabled === true
}

export function isRpgAccountJidDisabled(jid, users = global.db?.data?.users || {}) {
  return isRpgAccountDisabled(getAccountByJid({ users }, jid))
}

export function findDisabledRpgAccount(jids, users = global.db?.data?.users || {}) {
  for (const jid of [...new Set((jids || []).filter(Boolean))]) {
    const account = getAccountByJid({ users }, jid)
    if (isRpgAccountDisabled(account)) return { jid, account }
  }
  return null
}

function summarizeCollections(value, state, seen = new WeakSet()) {
  if (!isObject(value) || seen.has(value)) return
  seen.add(value)

  if (Array.isArray(value)) return
  for (const [key, nested] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase()
    if (collectionKeys.has(normalizedKey) && isObject(nested)) {
      const entries = Array.isArray(nested) ? nested : Object.values(nested)
      state.itemStacks += entries.length
      for (const entry of entries) {
        const quantity = Number(entry && typeof entry === 'object'
          ? entry.count ?? entry.quantity ?? entry.jumlah ?? entry.qty
          : entry)
        if (Number.isFinite(quantity) && quantity > 0) state.itemUnits += quantity
      }
    }
    if (/(?:history|logs?|transactions?|riwayat)/i.test(key) && isObject(nested)) {
      state.historyEntries += Array.isArray(nested) ? nested.length : Object.keys(nested).length
      continue
    }
    summarizeCollections(nested, state, seen)
  }
}

export function summarizeRpgAccount(account) {
  const state = { itemStacks: 0, itemUnits: 0, historyEntries: 0 }
  summarizeCollections(account || {}, state)
  return {
    level: Number(account?.rpg?.level ?? account?.level) || 0,
    money: String(account?.money ?? 0),
    itemStacks: state.itemStacks,
    itemUnits: state.itemUnits,
    historyEntries: state.historyEntries
  }
}

function makeBackupId(backups) {
  let id
  do {
    id = randomBytes(4).toString('hex')
  } while (backups.some(backup => backup.id === id))
  return id
}

function makePathSnapshots(rootName, rootValue, sourceJid, targetJid, path = [], changes = []) {
  if (!isObject(rootValue)) return changes

  if (!Array.isArray(rootValue)) {
    const hasSource = Object.prototype.hasOwnProperty.call(rootValue, sourceJid)
    const hasTarget = Object.prototype.hasOwnProperty.call(rootValue, targetJid)
    if (hasSource || hasTarget) {
      changes.push({
        root: rootName,
        path: [...path, targetJid],
        existed: hasTarget,
        value: hasTarget ? clone(rootValue[targetJid]) : undefined
      })
      if (hasSource) rootValue[targetJid] = clone(rootValue[sourceJid])
      else delete rootValue[targetJid]
    }
  }

  for (const [key, nested] of Object.entries(rootValue)) {
    if (!Array.isArray(rootValue) && (key === sourceJid || key === targetJid)) continue
    makePathSnapshots(rootName, nested, sourceJid, targetJid, [...path, key], changes)
  }
  return changes
}

function applyPathSnapshots(data, snapshots) {
  for (const snapshot of snapshots) {
    const { root, path, existed, value } = snapshot
    if (!path.length) continue
    if (!isObject(data[root])) data[root] = {}
    let parent = data[root]
    for (let index = 0; index < path.length - 1; index += 1) {
      const key = path[index]
      if (!isObject(parent[key])) {
        const nextKey = path[index + 1]
        parent[key] = /^\d+$/.test(String(nextKey)) ? [] : {}
      }
      parent = parent[key]
    }
    const lastKey = path[path.length - 1]
    if (existed) parent[lastKey] = clone(value)
    else delete parent[lastKey]
  }
}

function preserveTargetMetadata(account, target, activate = true) {
  const result = clone(account)
  for (const key of protectedAccountKeys) delete result[key]
  for (const key of protectedAccountKeys) {
    if (Object.prototype.hasOwnProperty.call(target || {}, key)) result[key] = clone(target[key])
  }
  if (result.rpg && typeof result.rpg === 'object') {
    result.rpg.premium = target?.premium === true || Number(target?.premiumTime || 0) > Date.now()
  }
  if (activate) {
    result.rpgDisabled = false
    delete result.rpgDisabledAt
    delete result.rpgDisabledBy
  }
  return result
}

export function prepareRpgAccountTransfer(data, sourceJid, targetJid, actorJid) {
  if (!sourceJid || !targetJid || sourceJid === targetJid) {
    throw new Error('Akun sumber dan tujuan harus berbeda.')
  }
  const users = data.users || (data.users = {})
  const source = users[sourceJid]
  if (!source) throw new Error('Data akun sumber tidak ditemukan.')

  const previousSource = clone(source)
  const targetExisted = Object.prototype.hasOwnProperty.call(users, targetJid)
  const previousTarget = targetExisted ? clone(users[targetJid]) : null
  const backupStore = data.rpgAccountBackups || (data.rpgAccountBackups = {})
  const previousBackups = clone(backupStore[targetJid] || [])
  const backups = backupStore[targetJid] || (backupStore[targetJid] = [])
  const backupId = makeBackupId(backups)
  const externalSnapshots = []

  const before = summarizeRpgAccount(previousTarget)
  const after = summarizeRpgAccount(source)
  for (const [rootName, rootValue] of Object.entries(data)) {
    if (excludedRootKeys.has(rootName) || !rpgDataRootPattern.test(rootName)) continue
    makePathSnapshots(rootName, rootValue, sourceJid, targetJid, [], externalSnapshots)
  }

  backups.push({
    id: backupId,
    createdAt: Date.now(),
    source: sourceJid,
    target: targetJid,
    accountExisted: targetExisted,
    account: previousTarget,
    externalSnapshots
  })

  users[targetJid] = preserveTargetMetadata(source, previousTarget)
  source.rpgDisabled = true
  source.rpgDisabledAt = Date.now()
  source.rpgDisabledBy = actorJid

  return {
    backupId,
    before,
    after,
    externalCount: externalSnapshots.length,
    rollback() {
      users[sourceJid] = previousSource
      if (targetExisted) users[targetJid] = previousTarget
      else delete users[targetJid]
      applyPathSnapshots(data, externalSnapshots)
      if (previousBackups.length) backupStore[targetJid] = previousBackups
      else delete backupStore[targetJid]
    }
  }
}

export function getRpgAccountBackups(data, targetJid) {
  return data?.rpgAccountBackups?.[targetJid] || []
}

export function prepareRpgAccountRestore(data, targetJid, backupId) {
  const users = data.users || (data.users = {})
  const backups = getRpgAccountBackups(data, targetJid)
  const backup = backups.find(item => item.id === backupId)
  if (!backup) throw new Error('Backup tidak ditemukan untuk akun tujuan tersebut.')

  const targetExisted = Object.prototype.hasOwnProperty.call(users, targetJid)
  const previousTarget = targetExisted ? clone(users[targetJid]) : null
  const previousRestoredAt = backup.restoredAt
  const currentExternalSnapshots = backup.externalSnapshots.map(snapshot => {
    const root = data[snapshot.root]
    let current = root
    for (const key of snapshot.path) {
      if (!isObject(current) || !Object.prototype.hasOwnProperty.call(current, key)) {
        current = undefined
        break
      }
      current = current[key]
    }
    return {
      root: snapshot.root,
      path: snapshot.path,
      existed: current !== undefined,
      value: current === undefined ? undefined : clone(current)
    }
  })
  const before = summarizeRpgAccount(previousTarget)

  if (backup.accountExisted) {
    users[targetJid] = preserveTargetMetadata(backup.account, previousTarget, false)
  }
  else delete users[targetJid]
  applyPathSnapshots(data, backup.externalSnapshots)
  backup.restoredAt = Date.now()

  return {
    before,
    after: summarizeRpgAccount(users[targetJid]),
    externalCount: backup.externalSnapshots.length,
    rollback() {
      if (targetExisted) users[targetJid] = previousTarget
      else delete users[targetJid]
      applyPathSnapshots(data, currentExternalSnapshots)
      if (previousRestoredAt === undefined) delete backup.restoredAt
      else backup.restoredAt = previousRestoredAt
    }
  }
}

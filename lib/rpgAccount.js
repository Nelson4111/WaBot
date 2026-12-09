import { randomBytes } from 'node:crypto'
import { addRpgMoney, compareRpgMoney, normalizeRpgMoney } from './rpgMoney.js'

const protectedAccountKeys = [
  'id', 'jid', 'phoneNumber', 'name', 'pushName', 'verifiedName',
  'registered', 'regTime', 'age', 'gender', 'isCoOwner', 'isOwner',
  'owner', 'isAdmin', 'admin', 'isBanned', 'banned', 'ban', 'warn', 'banReason',
  'premium', 'isPremium', 'premiumTime', 'premiumUntil', 'afk', 'afkTime',
  'coOwnerProtectionUntil', 'coOwnerBirthdayGiftClaims',
  'aiMemory', 'profile', 'rpgDisabled', 'rpgDisabledAt',
  'rpgDisabledBy', 'rpgFreeze', 'rpgFreezeSelfUseWeek'
]

const rpgDataRootPattern = /^(?:rpg|csm|casino|guild|crime|fitnah|wanted|penjara|prison|raid|lottery|tax|bank|arena|dungeon|adventure|mount|pet|fish|pokemon|yt|youtube|home|craft|inventory|farming|daily|routine|kabur|visit|talk|breakout|shelter|auction|trade|treasure|shop|storage|vault|skill|quest|market|warehouse|gacha|character|plant|harvest|money|temp)/i
const identityGroupRoots = new Set(['guilds', 'mountTeams', 'prisonBreakouts'])
const identityArrayRoots = new Set(['penjara'])
const pendingCrimeRoots = new Set(['fitnahPending'])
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
  const countEntries = value => Array.isArray(value)
    ? value.length
    : isObject(value)
      ? Object.keys(value).length
      : 0
  const petCount = countEntries(account?.pets ?? account?.rpg?.pets) ||
    (account?.pet?.tipe && account.pet.tipe !== 'none' ? 1 : 0)
  return {
    level: Number(account?.rpg?.level ?? account?.level) || 0,
    money: String(account?.money ?? 0),
    bank: String(account?.rpg?.bank ?? account?.bank ?? 0),
    pets: petCount,
    relationships: countEntries(account?.harem ?? account?.rpg?.harem),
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

function remapJidReferences(data, value, sourceJid, targetJid, seen = new WeakSet(), propertyKey = '') {
  if (!isObject(value) || seen.has(value)) return false
  seen.add(value)
  let changed = false

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index]
      if (typeof item === 'string' && item.includes('@') &&
          canonicalAccountJid(data, item) === sourceJid) {
        value[index] = targetJid
        changed = true
      } else if (isObject(item)) {
        changed = remapJidReferences(data, item, sourceJid, targetJid, seen) || changed
      }
    }
    if (['members', 'players'].includes(propertyKey) && changed) {
      const seenMembers = new Set()
      const uniqueMembers = value.filter(member => {
        if (typeof member !== 'string') return true
        const key = canonicalAccountJid(data, member) || member
        if (seenMembers.has(key)) return false
        seenMembers.add(key)
        return true
      })
      if (uniqueMembers.length !== value.length) {
        value.splice(0, value.length, ...uniqueMembers)
        changed = true
      }
    }
    return changed
  }

  for (const [key, item] of Object.entries(value)) {
    if (canonicalAccountJid(data, key) === sourceJid) {
      value[targetJid] = clone(item)
      delete value[key]
      changed = true
      if (isObject(value[targetJid])) {
        changed = remapJidReferences(data, value[targetJid], sourceJid, targetJid, seen) || changed
      }
      continue
    }
    if (typeof item === 'string' && item.includes('@') &&
        canonicalAccountJid(data, item) === sourceJid) {
      value[key] = targetJid
      changed = true
    } else if (isObject(item)) {
      changed = remapJidReferences(data, item, sourceJid, targetJid, seen, key) || changed
    }
  }
  return changed
}

function makePathSnapshots(data, rootName, rootValue, sourceJid, targetJid, path = [], changes = []) {
  if (!isObject(rootValue)) return changes

  if (Array.isArray(rootValue)) {
    const previous = clone(rootValue)
    if (remapJidReferences(data, rootValue, canonicalAccountJid(data, sourceJid), targetJid, new WeakSet(), String(path[path.length - 1] || ''))) {
      changes.push({ root: rootName, path, existed: true, value: previous })
    }
  } else {
    const sourceKey = findMatchingJidKey(data, rootValue, sourceJid)
    const targetKey = findMatchingJidKey(data, rootValue, targetJid)
    if (sourceKey || targetKey) {
      const destinationKey = targetKey || targetJid
      changes.push({
        root: rootName,
        path: [...path, destinationKey],
        existed: Boolean(targetKey),
        value: targetKey ? clone(rootValue[targetKey]) : undefined
      })
      if (sourceKey) {
        rootValue[destinationKey] = clone(rootValue[sourceKey])
        remapJidReferences(data, rootValue[destinationKey], canonicalAccountJid(data, sourceJid), targetJid)
      } else delete rootValue[destinationKey]
    }

    for (const [key, nested] of Object.entries(rootValue)) {
      if (key === sourceKey || key === targetKey) continue
      if (typeof nested === 'string' && nested.includes('@') &&
          canonicalAccountJid(data, nested) === canonicalAccountJid(data, sourceJid)) {
        changes.push({ root: rootName, path: [...path, key], existed: true, value: nested })
        rootValue[key] = targetJid
      } else {
        makePathSnapshots(data, rootName, nested, sourceJid, targetJid, [...path, key], changes)
      }
    }
  }
  return changes
}

function canonicalAccountJid(data, value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  const raw = value.trim().split(':')[0]
  const resolved = global.lids?.[raw] || data?.lids?.[raw]
  if (resolved && resolved !== raw) return canonicalAccountJid(data, resolved)
  const [user, server] = raw.split('@')
  if (!user) return ''
  if (!server) return `${user.replace(/\D/g, '')}@s.whatsapp.net`
  if (server === 'c.us') return `${user.replace(/\D/g, '')}@s.whatsapp.net`
  return `${user}@${server}`
}

function findMatchingJidKey(data, value, jid) {
  const identity = canonicalAccountJid(data, jid)
  return Object.keys(value || {}).find(key => canonicalAccountJid(data, key) === identity)
}

function findAccountKeyByIdentity(data, identity) {
  return Object.keys(data?.users || {}).find(key =>
    canonicalAccountJid(data, key) === identity
  )
}

function snapshotAndCancelPendingCrime(data, accountJids, rollbackSnapshots) {
  const pendingRoot = data.fitnahPending
  if (!isObject(pendingRoot) || Array.isArray(pendingRoot)) return 0

  const identities = new Set(accountJids.map(jid => canonicalAccountJid(data, jid)).filter(Boolean))
  const pendingEntries = Object.entries(pendingRoot).filter(([key, pending]) =>
    isObject(pending) &&
    (identities.has(canonicalAccountJid(data, key)) ||
      identities.has(canonicalAccountJid(data, pending.sender)) ||
      identities.has(canonicalAccountJid(data, pending.target)))
  )
  if (!pendingEntries.length) return 0

  const refunds = pendingEntries.map(([key, pending]) => {
    const senderIdentity = canonicalAccountJid(data, pending.sender)
    const senderKey = findAccountKeyByIdentity(data, senderIdentity)
    if (!senderKey) throw new Error(`Tidak dapat membatalkan Fitnah tertunda: akun pelaku ${pending.sender} tidak ditemukan.`)
    const wager = normalizeRpgMoney(pending.wager)
    if (compareRpgMoney(wager, 0) < 0) {
      throw new Error('Tidak dapat membatalkan Fitnah tertunda: nilai taruhan tidak valid.')
    }
    return {
      key,
      senderKey,
      wager
    }
  })

  rollbackSnapshots.push({
    root: 'fitnahPending',
    path: [],
    existed: true,
    value: clone(pendingRoot)
  })
  const snapshottedSenders = new Set()
  const snapshottedMoney = new Set()
  for (const refund of refunds) {
    const sender = data.users[refund.senderKey]
    const moneyKey = isObject(data.money) && !Array.isArray(data.money)
      ? findMatchingJidKey(data, data.money, refund.senderKey)
      : undefined
    if (moneyKey) {
      if (!snapshottedMoney.has(moneyKey)) {
        rollbackSnapshots.push({
          root: 'money',
          path: [moneyKey],
          existed: true,
          value: clone(data.money[moneyKey])
        })
        snapshottedMoney.add(moneyKey)
      }
      data.money[moneyKey] = addRpgMoney(
        normalizeRpgMoney(data.money[moneyKey]),
        refund.wager
      )
    } else {
      if (!snapshottedSenders.has(refund.senderKey)) {
        rollbackSnapshots.push({
          root: 'users',
          path: [refund.senderKey, 'money'],
          existed: Object.prototype.hasOwnProperty.call(sender, 'money'),
          value: Object.prototype.hasOwnProperty.call(sender, 'money') ? clone(sender.money) : undefined
        })
        snapshottedSenders.add(refund.senderKey)
      }
      sender.money = addRpgMoney(normalizeRpgMoney(sender.money), refund.wager)
    }
    delete pendingRoot[refund.key]
  }
  return pendingEntries.length
}

function remapGroupJidReferences(data, value, sourceJid, targetJid, seen = new WeakSet(), propertyKey = '') {
  if (!isObject(value) || seen.has(value)) return false
  seen.add(value)
  let changed = false

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index]
      if (typeof item === 'string' && canonicalAccountJid(data, item) === sourceJid) {
        value[index] = targetJid
        changed = true
      } else if (isObject(item)) {
        changed = remapGroupJidReferences(data, item, sourceJid, targetJid, seen) || changed
      }
    }
    if (['members', 'players'].includes(propertyKey) && changed) {
      const seenMembers = new Set()
      const uniqueMembers = value.filter(member => {
        if (typeof member !== 'string') return true
        const key = canonicalAccountJid(data, member) || member
        if (seenMembers.has(key)) return false
        seenMembers.add(key)
        return true
      })
      if (uniqueMembers.length !== value.length) {
        value.splice(0, value.length, ...uniqueMembers)
        changed = true
      }
    }
    return changed
  }

  for (const key of Object.keys(value)) {
    const item = value[key]
    if (canonicalAccountJid(data, key) === sourceJid) {
      value[targetJid] = clone(item)
      delete value[key]
      changed = true
      if (isObject(value[targetJid])) {
        changed = remapGroupJidReferences(data, value[targetJid], sourceJid, targetJid, seen) || changed
      }
      continue
    }
    if (typeof item === 'string' && canonicalAccountJid(data, item) === sourceJid) {
      value[key] = targetJid
      changed = true
    } else if (isObject(item)) {
      changed = remapGroupJidReferences(data, item, sourceJid, targetJid, seen, key) || changed
    }
  }
  return changed
}

function hasGroupJidReference(data, value, jid, seen = new WeakSet()) {
  if (typeof value === 'string') return canonicalAccountJid(data, value) === jid
  if (!isObject(value) || seen.has(value)) return false
  seen.add(value)

  if (Array.isArray(value)) {
    return value.some(item => hasGroupJidReference(data, item, jid, seen))
  }
  return Object.entries(value).some(([key, item]) =>
    canonicalAccountJid(data, key) === jid || hasGroupJidReference(data, item, jid, seen)
  )
}

function removeGroupJidKeyedEntries(data, value, jid, seen = new WeakSet()) {
  if (!isObject(value) || seen.has(value)) return false
  seen.add(value)
  let changed = false
  if (Array.isArray(value)) {
    for (const item of value) {
      changed = removeGroupJidKeyedEntries(data, item, jid, seen) || changed
    }
    return changed
  }
  for (const [key, item] of Object.entries(value)) {
    if (canonicalAccountJid(data, key) === jid) {
      delete value[key]
      changed = true
    } else {
      changed = removeGroupJidKeyedEntries(data, item, jid, seen) || changed
    }
  }
  return changed
}

function removeTargetFromIdentityGroup(data, record, targetJid) {
  let changed = false
  const memberKey = Array.isArray(record.members)
    ? 'members'
    : Array.isArray(record.players)
      ? 'players'
      : ''
  const memberList = memberKey ? record[memberKey] : []
  const remainingMembers = memberList.filter(member =>
    typeof member !== 'string' || canonicalAccountJid(data, member) !== targetJid
  )
  if (remainingMembers.length !== memberList.length) {
    record[memberKey] = remainingMembers
    changed = true
  }

  const wasLeader = canonicalAccountJid(data, record.leader) === targetJid ||
    canonicalAccountJid(data, record.creator) === targetJid
  const nextLeader = remainingMembers.find(member => typeof member === 'string')
  for (const key of ['leader', 'coLeader', 'owner', 'creator', 'createdBy']) {
    if (canonicalAccountJid(data, record[key]) !== targetJid) continue
    if (wasLeader && key === 'leader' && nextLeader) record[key] = nextLeader
    else if (wasLeader && ['owner', 'creator', 'createdBy'].includes(key) && nextLeader) record[key] = nextLeader
    else delete record[key]
    changed = true
  }

  changed = removeGroupJidKeyedEntries(data, record, targetJid) || changed

  const hasMembersList = memberKey && Array.isArray(record[memberKey])
  if (hasMembersList && record[memberKey].length === 0) return { changed, removeRecord: true }
  if (wasLeader && !nextLeader) return { changed, removeRecord: true }
  return { changed, removeRecord: false }
}

function snapshotAndRemapIdentityGroupRoot(data, rootName, sourceJid, targetJid, snapshots) {
  const root = data[rootName]
  if (!isObject(root) || Array.isArray(root)) return 0
  const sourceIdentity = canonicalAccountJid(data, sourceJid)
  const targetIdentity = canonicalAccountJid(data, targetJid)
  if (!sourceIdentity || !targetIdentity) return 0

  let changedCount = 0
  for (const [recordId, record] of Object.entries(root)) {
    if (!isObject(record)) continue
    const previous = clone(record)
    const hasSource = hasGroupJidReference(data, record, sourceIdentity)
    const hasTarget = hasGroupJidReference(data, record, targetIdentity)
    let changed = false
    let removeRecord = false
    if (hasSource) {
      changed = remapGroupJidReferences(data, record, sourceIdentity, targetJid)
    } else if (hasTarget) {
      const result = removeTargetFromIdentityGroup(data, record, targetIdentity)
      changed = result.changed
      removeRecord = result.removeRecord
    }
    if (!changed) continue
    snapshots.push({
      root: rootName,
      path: [recordId],
      existed: true,
      value: previous
    })
    if (removeRecord) delete root[recordId]
    changedCount += 1
  }
  return changedCount
}

function snapshotAndRemapIdentityArrayRoot(data, rootName, sourceJid, targetJid, snapshots) {
  const root = data[rootName]
  if (!Array.isArray(root)) return 0
  const sourceIdentity = canonicalAccountJid(data, sourceJid)
  let changed = false
  const seen = new Set()
  const remapped = root
    .map(value => {
      if (typeof value !== 'string') return value
      return canonicalAccountJid(data, value) === sourceIdentity ? targetJid : value
    })
    .filter(value => {
      if (typeof value !== 'string') return true
      const identity = canonicalAccountJid(data, value) || value
      if (seen.has(identity)) {
        changed = true
        return false
      }
      seen.add(identity)
      return true
    })
  if (remapped.some((value, index) => value !== root[index]) || remapped.length !== root.length) changed = true
  if (!changed) return 0
  snapshots.push({ root: rootName, path: [], existed: true, value: clone(root) })
  root.splice(0, root.length, ...remapped)
  return 1
}

function snapshotAndRemoveIdentityGroupRoot(data, rootName, jid, snapshots) {
  const root = data[rootName]
  if (!isObject(root) || Array.isArray(root)) return 0
  const identity = canonicalAccountJid(data, jid)
  let changedCount = 0

  for (const [recordId, record] of Object.entries(root)) {
    if (!isObject(record) || !hasGroupJidReference(data, record, identity)) continue
    const previous = clone(record)
    const result = removeTargetFromIdentityGroup(data, record, identity)
    if (!result.changed) continue
    snapshots.push({ root: rootName, path: [recordId], existed: true, value: previous })
    if (result.removeRecord) delete root[recordId]
    changedCount += 1
  }
  return changedCount
}

function snapshotAndRemoveIdentityArrayRoot(data, rootName, jid, snapshots) {
  const root = data[rootName]
  if (!Array.isArray(root)) return 0
  const identity = canonicalAccountJid(data, jid)
  const remaining = root.filter(value =>
    typeof value !== 'string' || canonicalAccountJid(data, value) !== identity
  )
  if (remaining.length === root.length) return 0
  snapshots.push({ root: rootName, path: [], existed: true, value: clone(root) })
  root.splice(0, root.length, ...remaining)
  return 1
}

function snapshotAndRemoveJidKeyedEntries(data, rootName, value, jid, snapshots, path = []) {
  if (!isObject(value) || Array.isArray(value)) return 0
  const identity = canonicalAccountJid(data, jid)
  let changedCount = 0
  for (const [key, nested] of Object.entries(value)) {
    if (canonicalAccountJid(data, key) === identity) {
      snapshots.push({
        root: rootName,
        path: [...path, key],
        existed: true,
        value: clone(nested)
      })
      delete value[key]
      changedCount += 1
    } else if (isObject(nested) && !Array.isArray(nested)) {
      changedCount += snapshotAndRemoveJidKeyedEntries(
        data, rootName, nested, jid, snapshots, [...path, key]
      )
    }
  }
  return changedCount
}

function containsJidReference(data, value, identity, seen = new WeakSet()) {
  if (typeof value === 'string') {
    return value.includes('@') && canonicalAccountJid(data, value) === identity
  }
  if (!isObject(value) || seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) {
    return value.some(item => containsJidReference(data, item, identity, seen))
  }
  return Object.entries(value).some(([key, item]) =>
    canonicalAccountJid(data, key) === identity ||
    containsJidReference(data, item, identity, seen)
  )
}

function snapshotAndRemoveTempJidEntries(data, jid, snapshots) {
  const temp = data.temp
  if (!isObject(temp) || Array.isArray(temp)) return 0
  const identity = canonicalAccountJid(data, jid)
  let removed = 0

  for (const [storeName, store] of Object.entries(temp)) {
    if (!isObject(store) || Array.isArray(store)) continue
    for (const [key, entry] of Object.entries(store)) {
      if (canonicalAccountJid(data, key) !== identity &&
          !containsJidReference(data, entry, identity)) continue
      snapshots.push({
        root: 'temp',
        path: [storeName, key],
        existed: true,
        value: clone(entry)
      })
      delete store[key]
      removed += 1
    }
  }
  return removed
}

function applyPathSnapshots(data, snapshots) {
  for (const snapshot of snapshots) {
    const { root, path, existed, value } = snapshot
    if (!path.length) {
      if (existed) data[root] = clone(value)
      else delete data[root]
      continue
    }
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

function preserveTargetMetadata(account, target, activate = true, data, sourceJid, targetJid) {
  const result = clone(account)
  if (sourceJid && targetJid) {
    remapJidReferences(data, result, canonicalAccountJid(data, sourceJid), targetJid)
  }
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
  if (!sourceJid || !targetJid ||
      !canonicalAccountJid(data, sourceJid) ||
      canonicalAccountJid(data, sourceJid) === canonicalAccountJid(data, targetJid)) {
    throw new Error('Akun sumber dan tujuan harus berbeda.')
  }
  const users = data.users || (data.users = {})
  const source = users[sourceJid]
  if (!source) throw new Error('Data akun sumber tidak ditemukan.')

  const originalSource = clone(source)
  const targetExisted = Object.prototype.hasOwnProperty.call(users, targetJid)
  const originalTarget = targetExisted ? clone(users[targetJid]) : null
  const previousBackups = clone(data.rpgAccountBackups?.[targetJid] || [])
  const backupId = makeBackupId(previousBackups)
  const externalSnapshots = []
  const rollbackSnapshots = []
  const cancelledPendingCount = snapshotAndCancelPendingCrime(
    data, [sourceJid, targetJid], rollbackSnapshots
  )
  const previousTarget = targetExisted ? clone(users[targetJid]) : null
  const transferableSource = users[sourceJid]

  const before = summarizeRpgAccount(previousTarget)
  const after = summarizeRpgAccount(transferableSource)
  for (const [rootName, rootValue] of Object.entries(data)) {
    if (excludedRootKeys.has(rootName) || !rpgDataRootPattern.test(rootName)) continue
    if (pendingCrimeRoots.has(rootName)) continue
    if (identityArrayRoots.has(rootName)) {
      snapshotAndRemapIdentityArrayRoot(data, rootName, sourceJid, targetJid, externalSnapshots)
      continue
    }
    if (identityGroupRoots.has(rootName)) {
      snapshotAndRemapIdentityGroupRoot(data, rootName, sourceJid, targetJid, externalSnapshots)
      continue
    }
    makePathSnapshots(data, rootName, rootValue, sourceJid, targetJid, [], externalSnapshots)
  }

  const backupStore = data.rpgAccountBackups || (data.rpgAccountBackups = {})
  const backups = backupStore[targetJid] || (backupStore[targetJid] = [])
  backups.push({
    id: backupId,
    kind: 'transfer',
    createdAt: Date.now(),
    source: sourceJid,
    target: targetJid,
    accountExisted: targetExisted,
    account: previousTarget,
    externalSnapshots
  })

  users[targetJid] = preserveTargetMetadata(
    transferableSource, previousTarget, true, data, sourceJid, targetJid
  )
  users[targetJid].rpgLastTransferBackupId = backupId
  transferableSource.rpgDisabled = true
  transferableSource.rpgDisabledAt = Date.now()
  transferableSource.rpgDisabledBy = actorJid

  return {
    backupId,
    before,
    after,
    externalCount: externalSnapshots.length + cancelledPendingCount,
    cancelledPendingCount,
    rollback() {
      users[sourceJid] = originalSource
      if (targetExisted) users[targetJid] = originalTarget
      else delete users[targetJid]
      applyPathSnapshots(data, rollbackSnapshots)
      applyPathSnapshots(data, externalSnapshots)
      if (previousBackups.length) backupStore[targetJid] = previousBackups
      else delete backupStore[targetJid]
    }
  }
}

export function prepareRpgAccountReset(data, jid) {
  const users = data.users || (data.users = {})
  const account = users[jid]
  if (!account) throw new Error('Data akun untuk di-reset tidak ditemukan.')

  const originalAccount = clone(account)
  const previousBackups = clone(data.rpgAccountBackups?.[jid] || [])
  const backupId = makeBackupId(previousBackups)
  const externalSnapshots = []
  const rollbackSnapshots = []
  const cancelledPendingCount = snapshotAndCancelPendingCrime(data, [jid], rollbackSnapshots)
  const previousAccount = clone(users[jid])
  const before = summarizeRpgAccount(previousAccount)

  for (const [rootName, rootValue] of Object.entries(data)) {
    if (excludedRootKeys.has(rootName) || !rpgDataRootPattern.test(rootName)) continue
    if (pendingCrimeRoots.has(rootName)) continue
    if (identityArrayRoots.has(rootName)) {
      snapshotAndRemoveIdentityArrayRoot(data, rootName, jid, externalSnapshots)
    } else if (identityGroupRoots.has(rootName)) {
      snapshotAndRemoveIdentityGroupRoot(data, rootName, jid, externalSnapshots)
    } else if (rootName === 'temp') {
      snapshotAndRemoveTempJidEntries(data, jid, externalSnapshots)
    } else {
      snapshotAndRemoveJidKeyedEntries(data, rootName, rootValue, jid, externalSnapshots)
    }
  }

  const backupStore = data.rpgAccountBackups || (data.rpgAccountBackups = {})
  const backups = backupStore[jid] || (backupStore[jid] = [])
  backups.push({
    id: backupId,
    kind: 'reset',
    createdAt: Date.now(),
    source: jid,
    target: jid,
    accountExisted: true,
    account: previousAccount,
    externalSnapshots
  })

  const resetPreservedKeys = new Set([
    ...protectedAccountKeys.filter(key =>
      !['rpgDisabled', 'rpgDisabledAt', 'rpgDisabledBy', 'rpgFreeze', 'rpgFreezeSelfUseWeek'].includes(key)
    ),
    'settings', 'profile', 'limit', 'autolevelup'
  ])
  const freshAccount = {}
  for (const key of resetPreservedKeys) {
    if (Object.prototype.hasOwnProperty.call(account, key)) {
      freshAccount[key] = clone(account[key])
    }
  }
  freshAccount.exp = 0
  freshAccount.level = 0
  freshAccount.money = '0'
  freshAccount.rpg = { level: 0, exp: 0, bank: '0' }
  freshAccount.rpgDisabled = false
  delete freshAccount.rpgDisabledAt
  delete freshAccount.rpgDisabledBy
  users[jid] = freshAccount

  return {
    backupId,
    before,
    after: summarizeRpgAccount(freshAccount),
    externalCount: externalSnapshots.length + cancelledPendingCount,
    cancelledPendingCount,
    rollback() {
      users[jid] = originalAccount
      applyPathSnapshots(data, rollbackSnapshots)
      applyPathSnapshots(data, externalSnapshots)
      if (previousBackups.length) backupStore[jid] = previousBackups
      else delete backupStore[jid]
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

import { smsg, resolveLid, mergeUserData } from './lib/simple.js'
import { format } from 'util'
import { fileURLToPath } from 'url'
import path, { join } from 'path'
import { unwatchFile, watchFile } from 'fs'
import chalk from 'chalk'
import fetch from 'node-fetch'
import similarity from 'similarity'
import { addChat } from './lib/totalchat.js'
import { generateWelcomeCard, generateGoodbyeCard } from './lib/cardGenerator.js'
import { sendDualGroupMessage } from './lib/dual-group-message.js'
import { toSmallNum } from './lib/style.js'
import { sendBotGroupIntro } from './lib/bot-intro.js'
import { isSecurityBlacklisted, isSecurityUnverified, trackSecurityJoin, trackSecurityLeave, verifySecurityMember, getSecurityAdminJids, securityJid } from './lib/securityProtocol.js'
import { botArbitrator } from './lib/botArbitrator.js'
import { ensurePatrolReleaseProtection, getActiveCrimeScore, getPatrolCaptureChance, getPatrolCapturePenalty, getPatrolProtectionRemaining, syncEscapeCrimeCounts } from './lib/crimeHelper.js'
import { getPatrolCaptureStory, isPatrolExemptCommand, PATROL_RESTRICTED_CRIME_COMMANDS, PATROL_RESTRICTED_RSHIP_ACTIONS } from './lib/patrolHelper.js'
import { loadDB, saveDB } from './lib/waifuHelper.js'
import { EXCLUSIVE_JAIL_BLOCKED_COMMANDS, registerPrisoner } from './lib/prisonHelper.js'
import { grantFreeDailyLimit, setUserLimit, syncUserLimit } from './lib/userLimit.js'
import { isPremiumAccount } from './lib/rpgPremium.js'
import { BANK_TIERS } from './lib/rpg-bankData.js'
import { isPlayerDead } from './lib/rpgDifficulty.js'
import {
    formatMaintenanceMessage,
    isMaintenanceBlockingCommand,
    isRpgCommand,
    isRpgPlugin,
    shouldSkipRpgPlugin
} from './lib/maintenance.js'
import {
    findFrozenRpgAccount,
    formatRpgFreezeDuration,
    getRpgFreezeRecord
} from './lib/rpgFreeze.js'
import {
    findDisabledRpgAccount,
    isRpgAccountDisabled
} from './lib/rpgAccount.js'
import { isSuspendedOwnerNumber } from './lib/ownerAccess.js'
import { normalizeRpgMoney } from './lib/rpgMoney.js'
import { isValidCipherMessage } from './lib/werewolfData.js'

/**
 * @type {import('@whiskeysockets/baileys')}
 */
const { proto } = (await import('@whiskeysockets/baileys')).default
const isNumber = x => typeof x === 'number' && !isNaN(x)
const isNumberOrBigInt = x => typeof x === 'bigint' || (typeof x === 'number' && !isNaN(x))
const EXCLUSIVE_JAIL_BLOCKED_COMMAND_SET = new Set(EXCLUSIVE_JAIL_BLOCKED_COMMANDS)
const delay = ms => isNumber(ms) && new Promise(resolve => setTimeout(resolve, ms))
const str2Regex = str => str.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&')

function getPrefixMatch(text, prefix) {
    if (typeof text !== 'string') return null
    let matches = (prefix instanceof RegExp ? [[prefix.exec(text), prefix]] :
        Array.isArray(prefix) ? prefix.map(p => {
            let re = p instanceof RegExp ? p : new RegExp(str2Regex(p))
            return [re.exec(text), re]
        }) :
        typeof prefix === 'string' ? [[new RegExp(str2Regex(prefix)).exec(text), new RegExp(str2Regex(prefix))]] :
        [[[], new RegExp]]
    ).find(p => p[0])
    return (matches?.[0] || '')[0] || null
}

function getCommandCandidate(text, prefix) {
    const usedPrefix = getPrefixMatch(text, prefix)
    if (!usedPrefix) return null
    const noPrefix = text.replace(usedPrefix, '').trim()
    const [command] = noPrefix.split(/\s+/).filter(Boolean)
    if (!command) return null
    return { usedPrefix, command: command.toLowerCase() }
}

function pluginAcceptsCommand(plugin, command) {
    const accepts = spec => {
        if (spec instanceof RegExp) {
            spec.lastIndex = 0
            return spec.test(command)
        }
        return typeof spec === 'string' && spec.toLowerCase() === command
    }
    return Array.isArray(plugin.command) ? plugin.command.some(accepts) : accepts(plugin.command)
}

function aliasesFromRegExp(re) {
    let source = re.source.replace(/^\^/, '').replace(/\$$/, '')
    while (/^\((?:\?:)?[^()]+\)$/.test(source)) source = source.replace(/^\((?:\?:)?/, '').replace(/\)$/, '')
    if (!/^[a-z0-9_|-]+$/i.test(source)) return []
    return source.split('|')
}

function getPluginCommandAliases(plugin) {
    const aliases = []
    const add = value => {
        if (!value) return
        let command = String(value).trim().split(/\s+/)[0].replace(/^[^\w-]+|[<[\]()>]+$/g, '').toLowerCase()
        if (command && /^[a-z0-9_-]+$/i.test(command)) aliases.push(command)
    }

    if (typeof plugin.command === 'string') add(plugin.command)
    else if (Array.isArray(plugin.command)) {
        for (const command of plugin.command) {
            if (command instanceof RegExp) aliasesFromRegExp(command).forEach(add)
            else add(command)
        }
    } else if (plugin.command instanceof RegExp) aliasesFromRegExp(plugin.command).forEach(add)

    if (Array.isArray(plugin.help)) plugin.help.forEach(add)
    else if (typeof plugin.help === 'string') add(plugin.help)

    return aliases
}

function levenshtein(a, b) {
    const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i])
    for (let j = 1; j <= b.length; j++) matrix[0][j] = j
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1
            matrix[i][j] = Math.min(
                matrix[i - 1][j] + 1,
                matrix[i][j - 1] + 1,
                matrix[i - 1][j - 1] + cost
            )
        }
    }
    return matrix[a.length][b.length]
}

function findCommandSuggestions(command) {
    if (!command || command.length < 3) return []
    const aliases = [...new Set(Object.values(global.plugins || {})
        .filter(plugin => plugin && !plugin.disabled)
        .flatMap(getPluginCommandAliases))]

    return aliases
        .filter(alias => alias !== command)
        .map(alias => {
            const sim = similarity(command, alias)
            const distance = levenshtein(command, alias)
            const maxDistance = command.length <= 5 ? 2 : command.length <= 9 ? 3 : 4
            const accepted = sim >= 0.55 || (sim >= 0.45 && distance <= maxDistance)
            const score = sim * 100 - distance * 5 + (alias[0] === command[0] ? 5 : 0)
            return { alias, sim, distance, accepted, score }
        })
        .filter(item => item.accepted)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map(item => item.alias)
}

async function replyCommandSuggestion(conn, m, candidate) {
    const suggestions = findCommandSuggestions(candidate.command)
    if (!suggestions.length) return
    const list = suggestions.map(alias => `│ › *${candidate.usedPrefix}${alias}*`).join('\n')
    await conn.reply(m.chat, `〔 ✦ *COMMAND TIDAK DITEMUKAN* 〕\n> Perintah *${candidate.usedPrefix}${candidate.command}* tidak ada.\n\n┌──〔 ✦ *REKOMENDASI* 〕\n${list}\n└────────────────────────`, m)
}


const lastPresenceSentAt = new Map()

const securityIntroKeywords = ['intro', 'nama', 'gender', 'askot', 'hobi', 'umur', 'salam kenal', '𝐒𝐚𝐥𝐚𝐦 𝐤𝐞𝐧𝐚𝐥', 'perkenalan', 'status', 'verify']

function isSecurityIntroMessage(text) {
    const normalized = String(text || '')
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[\u0300-\u036f]/g, '')
    return securityIntroKeywords.some(keyword => {
        const keywordPattern = keyword
            .split(/\s+/)
            .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('\\s+')
        return new RegExp(`(?:^|[^a-z0-9])${keywordPattern}(?:$|[^a-z0-9])`, 'i').test(normalized)
    })
}

const DEDUP_TTL_MS = 5 * 60 * 1000

function isDuplicateMessage(instance, id) {
    if (!instance || !id) return false
    if (!instance._processedMessageIds) instance._processedMessageIds = new Map()
    const now = Date.now()
    for (const [key, ts] of instance._processedMessageIds) {
        if (now - ts > DEDUP_TTL_MS) instance._processedMessageIds.delete(key)
    }
    if (instance._processedMessageIds.has(id)) return true
    instance._processedMessageIds.set(id, now)
    return false
}

/**
 * Resolves both bot and user participant objects from groupMetadata
 * Supporting phone JID, LID addressing, and numerical digits matching.
 */
export function resolveGroupMembers(conn, groupMetadata, sender) {
    const participants = Array.isArray(groupMetadata?.participants) ? groupMetadata.participants : []
    const decode = (id) => (conn?.decodeJid ? conn.decodeJid(id) : id) || ''

    // 1. Identify Bot
    const botJids = [
        decode(conn.user?.id || ''),
        decode(conn.user?.jid || ''),
        conn.user?.lid ? decode(conn.user.lid) : '',
        conn.user?.lid ? decode(conn.user.lid).split(':')[0] + '@lid' : '',
        conn.user?.id ? decode(conn.user.id).split(':')[0] + '@s.whatsapp.net' : ''
    ].filter(Boolean)

    const botDigits = [
        botJids[0]?.split('@')[0]?.replace(/\D/g, ''),
        conn.user?.lid ? decode(conn.user.lid).split('@')[0]?.split(':')[0]?.replace(/\D/g, '') : ''
    ].filter(Boolean)

    const bot = participants.find(u => {
        const pId = decode(u.id || u.jid || '')
        const pLid = decode(u.lid || '')
        const pPhone = decode(u.phoneNumber || '')
        const pDigits = [pId, pLid, pPhone].map(v => v.split('@')[0]?.replace(/\D/g, '')).filter(Boolean)

        if (botJids.some(bJid => [pId, pLid, pPhone].includes(bJid))) return true
        if (botDigits.some(bDig => pDigits.includes(bDig))) return true
        return false
    }) || {}

    // 2. Identify User / Sender
    const senderClean = decode(sender || '')
    const senderResolved = typeof resolveLid === 'function' ? resolveLid(senderClean) : ''
    const senderMapped = global.lids?.[sender] || global.lids?.[senderClean] || global.db?.data?.lids?.[sender] || global.db?.data?.lids?.[senderClean] || ''
    const senderJids = [
        senderClean,
        sender || '',
        senderResolved,
        senderMapped
    ].filter(Boolean)

    const senderDigits = [
        senderClean.split('@')[0]?.replace(/\D/g, ''),
        senderResolved ? senderResolved.split('@')[0]?.replace(/\D/g, '') : '',
        senderMapped ? senderMapped.split('@')[0]?.replace(/\D/g, '') : ''
    ].filter(Boolean)

    const user = participants.find(u => {
        const pId = decode(u.id || u.jid || '')
        const pLid = decode(u.lid || '')
        const pPhone = decode(u.phoneNumber || '')
        const pResolved = typeof resolveLid === 'function' ? (resolveLid(pId) || resolveLid(pLid)) : ''
        const pMapped = global.lids?.[pId] || global.lids?.[pLid] || ''
        const pDigits = [pId, pLid, pPhone, pResolved, pMapped].map(v => v.split('@')[0]?.replace(/\D/g, '')).filter(Boolean)

        if (senderJids.some(sJid => [pId, pLid, pPhone, pResolved, pMapped].includes(sJid))) return true
        if (senderDigits.some(sDig => pDigits.includes(sDig))) return true
        return false
    }) || {}

    return { bot, user }
}

export async function handler(chatUpdate) {
    // console.log('[EVENT MASUK]', new Date().toISOString(), 
    //     'jumlah pesan:', chatUpdate?.messages?.length, 
    //     'type:', chatUpdate?.type)
    this.msgqueque = this.msgqueque || []
    if (!chatUpdate || chatUpdate.type !== 'notify') return
    this.pushMessage(chatUpdate.messages).catch(console.error)
    
    for (const message of chatUpdate.messages) {
        processMessage.call(this, message, chatUpdate).catch((err) => {
            console.error('[PROCESS MESSAGE ERROR]', err?.message || err)
        })
    }
}

async function processMessage(m, chatUpdate) {
    const conn = this
    // console.log('[PM START]', new Date().toISOString(), m?.key?.id)
    
    try {
        if (opts['autoread']) await this.readMessages([m.key])
    } catch (err) {
        console.error('[AUTOREAD GAGAL]', err?.message)
    }

    if (!m) {
        // console.log('[PM DROP: !m]')
        return  
    }



    // Deduplikasi dipindah ke bawah setelah validasi m.mtype selesai

    if (global.db?.data == null && typeof global.loadDatabase === 'function') await global.loadDatabase()
    try {
        m = smsg(this, m) || m
        if (!m) {
            // console.log('[PM DROP: !smsg(m)]')
            return
        }
        
        // console.log('[PM MSG DETAIL]', {
        //     id: m.key?.id,
        //     fromMe: m.fromMe,
        //     sender: m.sender,
        //     chat: m.chat,
        //     mtype: m.mtype,
        //     text: m.text,
        //     isGroup: m.isGroup,
        //     hasMessage: !!m.message
        // })

        // ANTIDELETE: Tangkap pesan yang dihapus sebelum protocolMessage di-drop
        if (m.mtype === 'protocolMessage' || m.message?.protocolMessage) {
            let protocolMsg = m.message?.protocolMessage || m.msg
            if (protocolMsg && (protocolMsg.type === 0 || protocolMsg.type === 'REVOKE') && protocolMsg.key) {
                let targetKey = protocolMsg.key
                let targetChat = targetKey.remoteJid || m.chat
                let chatSettings = global.db?.data?.chats?.[targetChat]
                if (chatSettings && chatSettings.delete && !targetKey.fromMe) {
                    try {
                        let chatStore = this.chats?.[targetChat] || conn.chats?.[targetChat]
                        let cachedMsg = chatStore?.messages?.[targetKey.id]
                        if (cachedMsg && cachedMsg.message) {
                            const { handleAntidelete } = await import('./plugins/system/_antidelete.js').catch(() => ({}))
                            if (typeof handleAntidelete === 'function') {
                                await handleAntidelete(this, targetChat, cachedMsg, targetKey).catch(e => console.error('[ANTIDELETE]', e))
                            }
                        }
                    } catch (errDel) {
                        console.error('[ANTIDELETE ERROR]:', errDel?.message)
                    }
                }
            }
        }

        // Cek langsung ke raw message object untuk menghindari bug getter mtype
        if (m.message && (m.message.protocolMessage || m.message.senderKeyDistributionMessage)) {
            // console.log('[PM DROP: protocol/senderKey in raw message]')
            return
        }
        if (m.mtype === 'protocolMessage' || m.mtype === 'senderKeyDistributionMessage' || !m.mtype) {
            // console.log('[PM DROP: mtype invalid or empty]', m.mtype)
            return
        }

        const werewolfRoom = this.werewolf?.[m.chat]
        const deadWerewolfPlayer = werewolfRoom?.status && werewolfRoom.player?.find(player => player.id === m.sender && player.isdead && player.role !== 'ghost')
        const hunterShootCommand = /^[.\/#!](?:(?:ww|werewolf|gr|gameroles)\s+(?:(?:ww|werewolf|mafia|killer|assassin|assasin|assasins|impostor|imposter|alien|parasite|vigilante|mayhem|custom)\s+)?|(?:mafia|killer|assassin|assasin|assasins|impostor|imposter|alien|parasite|vigilante|mayhem|custom)\s+)shoot\b/i.test(m.text || '')
        const allowedHunterResponse = deadWerewolfPlayer?.pendingHunter && hunterShootCommand
        if (m.isGroup && deadWerewolfPlayer && !allowedHunterResponse) {
            try {
                await this.sendMessage(m.chat, { delete: m.key })
            } catch (error) {
                console.error('[WEREWOLF DEAD MESSAGE DELETE FAILED]', error?.message)
            }
            return
        }

        const cipherPlayer = werewolfRoom?.status && !m.fromMe
            ? werewolfRoom.player?.find(player => player.id === m.sender && player.role === 'cipher' && !player.isdead)
            : null
        if (m.isGroup && cipherPlayer) {
            const cipherText = String(m.text || m.caption || m.msg?.caption || '').trim()
            const gameCommandBase = String(werewolfRoom.commandBase || '.ww').trim()
            const isCommand = (gameCommandBase && cipherText.startsWith(gameCommandBase)) || /^[./#!]/.test(cipherText)
            if (!isCommand && !isValidCipherMessage(cipherText)) {
                try {
                    await this.sendMessage(m.chat, { delete: m.key })
                } catch (error) {
                    console.error('[CIPHER MESSAGE DELETE FAILED]', error?.message)
                }
                return
            }
        }
        
        // JANGAN cache pesan yang belum terdekripsi (m.mtype kosong)
        // Cache hanya jika pesan valid, agar mekanisme retry dari Baileys tetap berjalan
        if (isDuplicateMessage(this, m.key.id)) {
            // console.log('[SKIP DUPLIKAT]', m.key.id)
            return
        }

        if (m.isGroup && m.sender && isSecurityUnverified(m.chat, m.sender, this)) {
            const hasIntroLink = String(m.text || '').toLowerCase().includes(`https://wa.me/${global.nomorcoown}`)
            const memberJid = securityJid(m.sender, this)
            const adminJids = await getSecurityAdminJids(m.chat, this)
            const adminMentions = adminJids.length
                ? adminJids.map(jid => `> ✦ @${jid.split('@')[0]}`).join('\n')
                : 'Admin grup tidak ditemukan.'

            if (hasIntroLink) {
                const verified = await verifySecurityMember(m.chat, m.sender, this)
                if (verified) {
                    await this.sendMessage(m.chat, {
                        text: `■━━━ 🔐 SECURITY VERIFIED ━━━■\n\nPesan intro telah diterima. User otomatis dihapus dari daftar Unverified.\n\nAdmin grup:\n${adminMentions}`,
                        mentions: adminJids
                    }, { quoted: m }).catch(err => console.error('[SECURITY VERIFIED NOTICE]', err?.message))
                }
                return
            }

            if (!isSecurityIntroMessage(m.text)) {
                await this.sendMessage(m.chat, { delete: m.key }).catch(err => console.error('[SECURITY MESSAGE DELETE]', err?.message))
                await this.sendMessage(m.chat, {
                    text: `■━━━ 🔐 SECURITY NOTICE ━━━■\n\nHalo @${memberJid.split('@')[0]}, Avelia mendeteksi kamu masih dalam status Under Review.\nSilakan memperkenalkan diri terlebih dahulu untuk menyelesaikan proses verifikasi dengan admin.\n\n⚠️ Jika dalam beberapa hari kamu belum melakukan intro atau verifikasi, akunmu dapat dikeluarkan dari grup demi menjaga kenyamanan dan keamanan bersama.\n\n> Hello @${memberJid.split('@')[0]}, Avelia has detected that you are still under review.\n> Please introduce yourself first to complete the verification process with the group admin.\n\n> ⚠️ If you do not introduce yourself or complete the verification within the next few days, you may be removed from the group for the comfort and security of everyone.\n\nAdmin grup:\n${adminMentions}`,
                    mentions: [...new Set([memberJid, ...adminJids])]
                }, { quoted: m }).catch(err => console.error('[SECURITY NOTICE]', err?.message))
                return
            }
        }
        
        
        m.exp = 0
        m.limit = false
        // auto typing & recording
        if (typeof this.sendPresenceUpdate === 'function') {
            const jid = m.chat
            const now = Date.now()
            const lastSent = lastPresenceSentAt.get(jid) || 0
            if (now - lastSent > 4000) { // throttle: maksimal sekali tiap 4 detik per chat
                lastPresenceSentAt.set(jid, now)
                
                if (global.autotyping) {
                    this.sendPresenceUpdate('composing', jid).catch((err) => {
                        console.error('[PRESENCE UPDATE FAILED]', jid, err?.message)
                    })
                } else if (global.autorecording) {
                    this.sendPresenceUpdate('recording', jid).catch((err) => {
                        console.error('[PRESENCE UPDATE FAILED]', jid, err?.message)
                    })
                }
            }
        }
        try {
            // DATABASE USER
            let rawSender = m.sender
            let canonicalSender = m.sender
            if (m.sender && m.sender.endsWith('@lid')) {
                const resolved = typeof resolveLid === 'function' ? resolveLid(m.sender) : (global.lids?.[m.sender] || global.db?.data?.lids?.[m.sender])
                if (resolved && resolved.endsWith('@s.whatsapp.net')) {
                    canonicalSender = resolved
                    m.sender = canonicalSender
                }
            }

            // Jika ada data di key LID lama dan sekarang terpetakan ke canonicalSender,
            // lakukan deep merge agar RPG, inventory, dan saldo tidak tercecer / bertabrakan
            if (rawSender && rawSender !== canonicalSender && global.db.data.users[rawSender]) {
                if (typeof global.db.data.users[canonicalSender] !== 'object') {
                    global.db.data.users[canonicalSender] = {}
                }
                mergeUserData(global.db.data.users[canonicalSender], global.db.data.users[rawSender])
                delete global.db.data.users[rawSender]
            }

            let user = global.db.data.users[m.sender]
            if (typeof user !== 'object')
                global.db.data.users[m.sender] = {}
            if (user) {
                if (!isNumberOrBigInt(user.exp)) user.exp = 0
                if (!isNumber(user.level)) user.level = 0
                syncUserLimit(user)
                const freeDailyLimit = grantFreeDailyLimit(user)
                if (freeDailyLimit.granted && typeof global.db.write === 'function') {
                    await global.db.write()
                }
                if (user.registered !== true) user.registered = true
                if (!('name' in user) || !user.name) user.name = m.name
                if (!isNumber(user.age)) user.age = -1
                if (!isNumber(user.regTime)) user.regTime = +new Date()
                if (!isNumber(user.afk)) user.afk = -1
                if (!('afkReason' in user)) user.afkReason = ''
                if (!('banned' in user)) user.banned = false
                if (!('banReason' in user)) user.banReason = ''
                if (!('role' in user)) user.role = 'Free user'
                if (!('autolevelup' in user)) user.autolevelup = false
                if (!isNumberOrBigInt(user.balance)) user.balance = 0
                user.money = normalizeRpgMoney(user.money)
                user.bank = normalizeRpgMoney(user.bank)
            } else {
                global.db.data.users[m.sender] = {
                    exp: 0,
                    limit: 100,
                    balance: 0,
                    money: 0,
                    bank: 0,
                    totalDonasi: 0,
                    lastclaim: 0,
                    registered: true,
                    name: m.name,
                    age: -1,
                    regTime: +new Date(),
                    afk: -1,
                    afkReason: '',
                    banned: false,
                    banReason: '',
                    warn: 0,
                    level: 0,
                    role: 'Free user',
                    autolevelup: false,
                }
            }

            // DATABASE CHAT
            let chat = global.db.data.chats[m.chat]
            if (typeof chat !== 'object')
                global.db.data.chats[m.chat] = {}
            if (chat) {
                if (!('isBanned' in chat)) chat.isBanned = false
                if (!('welcome' in chat)) chat.welcome = true
                if (!('leave' in chat)) chat.leave = true
                if (!('detect' in chat)) chat.detect = false
                if (!('sWelcome' in chat)) chat.sWelcome = ''
                if (!('sBye' in chat)) chat.sBye = ''
                if (!('sPromote' in chat)) chat.sPromote = ''
                if (!('sDemote' in chat)) chat.sDemote = ''
                if (!('antiLink' in chat)) chat.antiLink = false
                if (!('antispam' in chat)) chat.antispam = false 
                if (!('viewonce' in chat)) chat.viewonce = false
                if (!('antiToxic' in chat)) chat.antiToxic = false
                if (!('toxicWarn' in chat) || typeof chat.toxicWarn !== 'object') chat.toxicWarn = {}
                if (!('antiImage' in chat)) chat.antiImage = false
                if (!('antiSticker' in chat)) chat.antiSticker = false
                if (!('antiTag' in chat)) chat.antiTag = false
                if (!('antiTagSw' in chat)) chat.antiTagSw = chat.antitagsw?.status || false
                if (!('antiTagSwCount' in chat) || typeof chat.antiTagSwCount !== 'object') chat.antiTagSwCount = chat.antitagsw?.count || {}
                if (!('antiSwgc' in chat)) chat.antiSwgc = false
                if (!('delete' in chat)) chat.delete = false
                if (!('autoSticker' in chat)) chat.autoSticker = false
                if (!('autolevelup' in chat)) chat.autolevelup = true
                if (!('autolevelupLevel' in chat) || typeof chat.autolevelupLevel !== 'number') chat.autolevelupLevel = 0
                if (!('premium' in chat)) chat.premium = false
                if (!('premiumTime' in chat)) chat.premiumTime = false
                if (!('menu' in chat)) chat.menu = false
                if (!('onlyadmin' in chat)) chat.onlyadmin = false
                if (!isNumber(chat.expired)) chat.expired = 0
            } else {
                global.db.data.chats[m.chat] = {
                    isBanned: false,
                    welcome: true,
                    leave: true,
                    detect: false,
                    sWelcome: '',
                    sBye: '',
                    sPromote: '',
                    sDemote: '',
                    antiLink: false,
                    antispam: false, 
                    viewonce: false,
                    antiToxic: false,
                    toxicWarn: {},
                    antiImage: false,
                    antiSticker: false,
                    antiTag: false,
                    antiTagSw: false,
                    antiTagSwCount: {},
                    antiSwgc: false,
                    delete: false,
                    expired: 0,
                    autoSticker: false,
                    autolevelup: true,
                    autolevelupLevel: 0,
                    premium: false,
                    premiumTime: false,
                    menu: true,
                    onlyadmin: false
                }
            }

            // DATABASE SETTINGS (Terisolasi per instance bot / Jadibot)
            const rawBotJid = this.user?.jid || this.user?.id || ''
            const botJid = (this.decodeJid ? this.decodeJid(rawBotJid) : rawBotJid).split('@')[0].split(':')[0] + '@s.whatsapp.net'
            let settings = global.db.data.settings[botJid]
            if (typeof settings !== 'object') global.db.data.settings[botJid] = {}
            if (this.user?.jid && this.user.jid !== botJid) {
                global.db.data.settings[this.user.jid] = global.db.data.settings[botJid]
            }
            if (this.user?.id && this.user.id !== botJid) {
                global.db.data.settings[this.user.id] = global.db.data.settings[botJid]
            }
            if (settings) {
                if (!('self' in settings)) settings.self = false
                if (!('autoread' in settings)) settings.autoread = false
                if (!('restrict' in settings)) settings.restrict = false
                if (!('anticall' in settings)) settings.anticall = true
                if (!('restartDB' in settings)) settings.restartDB = 0
                if (!isNumber(settings.totalDonasi)) settings.totalDonasi = 0
            } else {
                global.db.data.settings[botJid] = {
                    self: false,
                    autoread: false,
                    anticall: true,
                    restartDB: 0,
                    restrict: false,
                    totalDonasi: 0
                }
                if (this.user?.jid && this.user.jid !== botJid) global.db.data.settings[this.user.jid] = global.db.data.settings[botJid]
                if (this.user?.id && this.user.id !== botJid) global.db.data.settings[this.user.id] = global.db.data.settings[botJid]
            }
        } catch (e) {
            console.error(e)
        }
        // Totalchat
        if (m.isGroup && !m.isBaileys) {
            addChat(m.chat, m.sender)
        }
        if (typeof m.text !== 'string') m.text = ''
        const commandCandidate = getCommandCandidate(m.text, conn.prefix ? conn.prefix : global.prefix)

        const senderClean = conn.decodeJid(m.sender || '')
        const ownerRawNumbers = [
            ...(global.owner || []).map(([num]) => String(num).replace(/[^0-9]/g, '')),
            ...(global.hiddenowner || []).map(num => String(Array.isArray(num) ? num[0] : num).replace(/[^0-9]/g, ''))
        ].filter(Boolean)
        const botUserNum = String(conn.user?.id || conn.user?.jid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
        if (botUserNum) ownerRawNumbers.push(botUserNum)

        const senderDigits = senderClean.split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
        const rawSenderDigits = String(m.sender || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')

        const isSuspendedOwner = isSuspendedOwnerNumber(m.sender)
        const isROwner = !isSuspendedOwner && (m.fromMe || ownerRawNumbers.some(num => num && (senderDigits === num || rawSenderDigits === num)))
        const isCoOwner = !isSuspendedOwner && (global.db.data.users[senderClean]?.isCoOwner || global.db.data.users[m.sender]?.isCoOwner || false)
        const isOwner = !isSuspendedOwner && (isROwner || m.fromMe || isCoOwner)
        const isMods = isOwner || global.mods.map(v => String(v).replace(/[^0-9]/g, '')).some(num => num && (senderDigits === num || rawSenderDigits === num))
        const isPrems = isROwner ||
            isPremiumAccount(global.db.data.users[senderClean]) ||
            isPremiumAccount(global.db.data.users[m.sender])
        const maintenanceActive = Boolean(global.opts?.maintenance)
        const rpgMaintenanceActive = Boolean(global.opts?.rpgMaintenance)
        const senderAccount = global.db.data.users[senderClean] || global.db.data.users[m.sender]
        const senderRpgFreeze = getRpgFreezeRecord(senderAccount)
        const senderRpgDisabled = isRpgAccountDisabled(senderAccount)
        const mentionedTargets = [...(m.mentionedJid || []), m.quoted?.sender]
            .filter(Boolean)
            .map(jid => this.decodeJid?.(jid) || jid)
        const frozenRpgTarget = findFrozenRpgAccount(mentionedTargets)
        const disabledRpgTarget = findDisabledRpgAccount(mentionedTargets)
        const isRpgPanelCommand = isOwner &&
            ['rpgpanel', 'rpgowner', 'rp'].includes(commandCandidate?.command)
        const isRpgFreezeControlCommand =
            ['rpgfreeze', 'freezerpg'].includes(commandCandidate?.command)
        const isRpgAccountControlCommand =
            ['rpgaccount', 'rpgtransfer', 'rpgcopy', 'rpguser', 'rpgdisable', 'rpgenable', 'rpgreset']
                .includes(commandCandidate?.command)

        // Options Check (Owner exempt)
        if (!isOwner && !maintenanceActive) {
            if (opts['nyimak']) { /* console.log('[PM DROP: opts nyimak]'); */ return }
            if (opts['pconly'] && m.chat.endsWith('g.us')) { /* console.log('[PM DROP: opts pconly]'); */ return }
            if (opts['gconly'] && !m.chat.endsWith('g.us')) { /* console.log('[PM DROP: opts gconly]'); */ return }
            if (opts['swonly'] && m.chat !== 'status@broadcast') { /* console.log('[PM DROP: opts swonly]'); */ return }
        }

        if (!maintenanceActive && !isOwner && !m.fromMe && opts['self']) { /* console.log('[PM DROP: opts self]'); */ return }
        if (!maintenanceActive && !isOwner && !m.fromMe && global.db.data.settings?.[this.user?.jid]?.self) { /* console.log('[PM DROP: settings self]'); */ return }

        // Message Queue (Dihapus agar bot langsung membalas tanpa delay)
        /*
        if (m.text && !(isMods || isPrems)) {
            let queque = this.msgqueque, time = 1000 * 5
            const previousID = queque[queque.length - 1]
            queque.push(m.id || m.key.id)
            let intervalID = setInterval(async function () {
                if (queque.indexOf(previousID) === -1) clearInterval(intervalID)
                await delay(time)
            }, time)
        }
        */

        // -- AFK RESTORATION ditangani oleh plugins/afk/afk-_afk.js secara terarbitrase dengan Zen Shinto style --

        if (!m.isBaileys) {
            m.exp += Math.ceil(Math.random() * 10)
        }
        let usedPrefix
        let _user = global.db.data?.users?.[m.sender]
        let groupMetadata = {}
        if (m.isGroup) {
            this.chats = this.chats || {}
            let chat = this.chats[m.chat] || (this.chats[m.chat] = {})
            
            // Cek cache lokal terlebih dahulu sebelum fetch jaringan
            if (!chat.metadata && global.groupMetadataCache?.has(m.chat)) {
                chat.metadata = global.groupMetadataCache.get(m.chat).data
                chat.metadataTime = global.groupMetadataCache.get(m.chat).time
            } else if (!chat.metadata && global.memoryStore?.groupMetadata?.[m.chat]) {
                chat.metadata = global.memoryStore.groupMetadata[m.chat]
                chat.metadataTime = Date.now()
            }

            if (!chat.metadata || Date.now() - (chat.metadataTime || 0) > 900000) {
                try {
                    // Single-flight dedup: reuse in-flight promise jika ada
                    const jid = m.chat
                    const inFlight = conn._groupMetaInFlight
                    if (inFlight && inFlight.has(jid)) {
                        chat.metadata = await inFlight.get(jid)
                    } else {
                        chat.metadata = await conn.groupMetadata(jid)
                        if (global.updateGroupMetadataCache) {
                            global.updateGroupMetadataCache(jid, chat.metadata)
                        }
                    }
                    chat.metadataTime = Date.now()
                } catch (e) {
                    chat.metadataTime = Date.now() + 120000
                    console.error('GroupMetadata Fetch Error (backed off 2 min):', e?.message || e)
                }
            }
            groupMetadata = chat.metadata || {}
        }
        const participants = m.isGroup ? (groupMetadata.participants || []) : []
        const useLid = groupMetadata.addressingMode === 'lid'

        let user = {}
        let bot = {}

        if (m.isGroup) {
            const members = resolveGroupMembers(conn, groupMetadata, m.sender)
            user = members.user
            bot = members.bot
        }

        const isRAdmin = user?.admin === 'superadmin' || user?.isSuperAdmin || false
        const isAdmin = isOwner || isRAdmin || user?.admin === 'admin' || user?.isAdmin || false
        const isBotAdmin = bot?.admin === 'admin' || bot?.admin === 'superadmin' || bot?.isAdmin || bot?.isSuperAdmin || false

        if (m.isGroup && !m.fromMe) {
            const mutedUsers = global.db.data.chats[m.chat]?.mutedUsers || []
            const senderJids = [m.sender, user?.id, user?.jid, user?.lid, user?.phoneNumber]
                .filter(Boolean)
                .flatMap(jid => [jid, this.decodeJid?.(jid)].filter(Boolean))
            if (mutedUsers.some(jid => senderJids.includes(jid))) {
                if (isBotAdmin && m.key?.id) {
                    await this.sendMessage(m.chat, {
                        delete: {
                            remoteJid: m.chat,
                            fromMe: false,
                            id: m.key.id,
                            participant: m.key.participant || m.sender
                        }
                    }).catch(err => console.error('[MUTED MESSAGE DELETE FAILED]', err?.message))
                }
                return false
            }
        }
        
        // FAILOVER & ARBITRATION: Main Bot vs JadiBot in same group
        if (m.isGroup && !(await botArbitrator.coordinate(this, m, groupMetadata))) {
            return
        }

        if (!isRpgFreezeControlCommand && isMaintenanceBlockingCommand({
            command: commandCandidate?.command,
            plugins: global.plugins,
            maintenanceActive,
            rpgMaintenanceActive,
            isOwner
        })) {
            if (commandCandidate) {
                const settings = global.db.data.settings?.bot || {}
                const mode = maintenanceActive && !isOwner ? 'all' : 'rpg'
                const startedAt = mode === 'rpg'
                    ? global.opts.rpgMaintenanceStartedAt || settings.rpgMaintenanceStartedAt
                    : global.opts.maintenanceStartedAt || settings.maintenanceStartedAt
                await this.reply(m.chat, formatMaintenanceMessage(commandCandidate.usedPrefix, startedAt, Date.now(), mode), m)
            }
            return
        }

        if ((senderRpgFreeze || frozenRpgTarget) && commandCandidate &&
            isRpgCommand(commandCandidate.command, global.plugins) &&
            !isRpgFreezeControlCommand && !isRpgPanelCommand) {
            const freezeRecord = senderRpgFreeze || frozenRpgTarget.record
            const elapsed = Date.now() - Number(freezeRecord.startedAt)
            const freezeMessage = senderRpgFreeze
                ? `Akses RPG akunmu sedang dibekukan selama *${formatRpgFreezeDuration(elapsed)}*.\n` +
                  `> ↳ Tunggu Owner/Co-owner membuka akses, atau gunakan *${commandCandidate.usedPrefix}rpgfreeze off* untuk mengaktifkan kembali akunmu.`
                : `Aksi dibatalkan karena RPG @${frozenRpgTarget.jid.split('@')[0]} sedang dibekukan selama *${formatRpgFreezeDuration(elapsed)}*.\n` +
                  `> ↳ Progress akun tersebut tetap dijeda sampai dibuka kembali.`
            await this.reply(
                m.chat,
                `🧊 ${freezeMessage}`,
                m,
                frozenRpgTarget && !senderRpgFreeze ? { mentions: [frozenRpgTarget.jid] } : {}
            )
            botArbitrator.resolve(m.key?.id, this)
            return
        }

        if ((senderRpgDisabled || disabledRpgTarget) && commandCandidate &&
            (isRpgCommand(commandCandidate.command, global.plugins) ||
                ['csm', 'chainsaw'].includes(commandCandidate.command)) &&
            !isRpgAccountControlCommand && !isRpgPanelCommand) {
            const disabledTarget = disabledRpgTarget && !senderRpgDisabled
                ? disabledRpgTarget
                : null
            const disabledMessage = senderRpgDisabled
                ? 'Akun RPG-mu sedang dinonaktifkan. Hubungi Owner untuk mengaktifkannya kembali.'
                : `Aksi dibatalkan karena RPG ${disabledTarget.jid.split('@')[0]} sedang dinonaktifkan.`
            await this.reply(
                m.chat,
                `⛔ ${disabledMessage}`,
                m,
                disabledTarget ? { mentions: [disabledTarget.jid] } : {}
            )
            botArbitrator.resolve(m.key?.id, this)
            return
        }

        // ONLY ADMIN LOGIC
        if (m.isGroup && global.db.data.chats[m.chat]?.onlyadmin && !isAdmin && !isOwner) {
        return false
        }
        // ANTI SPAM FLOOD LOGIC
        let chat = global.db.data.chats[m.chat]
        if (chat && chat.antispam && !isOwner && !isAdmin && !m.fromMe) {
            this.spam = this.spam ? this.spam : {}
            let userSpam = m.sender
            let now = Date.now()
            if (!this.spam[userSpam]) this.spam[userSpam] = { times: [], warned: 0 }
            let userTrack = this.spam[userSpam]
            userTrack.times = userTrack.times.filter(t => now - t < 3000)
            userTrack.times.push(now)
            // Deteksi jika mengirim lebih dari 5 pesan dalam 3 detik
            if (userTrack.times.length > 5) {
                if (now - userTrack.warned > 10000) {
                    userTrack.warned = now
                    this.reply(m.chat, '*╭  〔 ◈ ᴀ ɴ ᴛ ɪ  ꜱ ᴘ ᴀ ᴍ 〕*\n> ⟡ Mohon jangan melakukan spam pesan di grup ini!\n> Beri jeda sejenak sebelum mengirim pesan kembali.\n*╰───────────────*', m)
                }
                if (isBotAdmin) {
                    await this.sendMessage(m.chat, {
                        delete: {
                            remoteJid: m.chat,
                            fromMe: false,
                            id: m.key.id,
                            participant: m.key.participant
                        }
                    }).catch(() => null)
                }
                return false
            }
        }

        const patrolArgs = commandCandidate
            ? m.text.slice(commandCandidate.usedPrefix.length).trim().split(/\s+/).slice(1)
            : []
        if (!senderRpgFreeze && commandCandidate && !isPatrolExemptCommand(commandCandidate.command, patrolArgs, {
            hasMention: Boolean(m.mentionedJid?.length),
            hasQuotedMessage: Boolean(m.quoted)
        })) {
            const isRpgActivity = Object.values(global.plugins || {}).some(plugin =>
                plugin && !plugin.disabled &&
                (plugin.tags?.includes('rpg') || plugin.tags?.includes('pasangan')) &&
                pluginAcceptsCommand(plugin, commandCandidate.command)
            )
            const userRPG = global.db.data.users[m.sender]?.rpg
            const now = Date.now()
            const commandParts = m.text.slice(commandCandidate.usedPrefix.length).trim().split(/\s+/)
            const command = (commandParts[0] || '').toLowerCase()
            const subcommand = (commandParts[1] || '').toLowerCase()
            const isCrimeCommand = PATROL_RESTRICTED_CRIME_COMMANDS.has(command) ||
                (command === 'rship' && PATROL_RESTRICTED_RSHIP_ACTIONS.has(subcommand))
            const isCurrentlyRestrictedRpg = Boolean(
                (userRPG?.penjara && now - userRPG.penjara < (Number(userRPG.lamaPenjara) || 0)) ||
                (userRPG?.kidnappedBy && now < (Number(userRPG.kidnappedUntil) || 0))
            )
            if (userRPG && !isCurrentlyRestrictedRpg && ensurePatrolReleaseProtection(userRPG, now)) {
                await saveDB(loadDB())
            }
            const crimeProtectionRemaining = getPatrolProtectionRemaining(userRPG, 'crime', now)
            const captureProtectionRemaining = getPatrolProtectionRemaining(userRPG, 'capture', now)

            if (isRpgActivity && isCrimeCommand && crimeProtectionRemaining > 0) {
                const remainingMinutes = Math.ceil(crimeProtectionRemaining / (60 * 1000))
                const hours = Math.floor(remainingMinutes / 60)
                const minutes = remainingMinutes % 60
                await conn.reply(
                    m.chat,
                    `⏳ Kamu masih berstatus mantan napi setelah diciduk patroli. Tindak kriminal baru bisa dilakukan lagi dalam *${hours ? `${hours} jam ` : ''}${minutes} menit*.`,
                    m
                )
                botArbitrator.resolve(m.key?.id, this)
                return
            }

            if (isRpgActivity && !isCurrentlyRestrictedRpg &&
                userRPG?.rehabilitation?.status !== 'active' && captureProtectionRemaining <= 0) {
                const wdb = loadDB()
                syncEscapeCrimeCounts(wdb, m.sender)
                const wantedData = wdb.crime?.[m.sender]
                const score = getActiveCrimeScore(wantedData)
                const captureChance = getPatrolCaptureChance(score)

                if (captureChance && Math.random() < captureChance) {
                    const now = Date.now()
                    const penalty = getPatrolCapturePenalty(score)
                    const durationMinutes = Math.ceil(penalty.durationMs / (60 * 1000))
                    const durationHours = Math.floor(durationMinutes / 60)
                    const remainingMinutes = durationMinutes % 60
                    const durationText = durationHours
                        ? `${durationHours} jam${remainingMinutes ? ` ${remainingMinutes} menit` : ''}`
                        : `${remainingMinutes} menit`
                    userRPG.penjara = now
                    userRPG.lamaPenjara = penalty.durationMs
                    userRPG.tebusan = penalty.ransom
                    userRPG.kasus = '👮 Patroli buronan'
                    userRPG.sel = registerPrisoner(wdb, m.sender)
                    userRPG.patrolCaughtAt = now
                    wantedData.ditangkap = (Number(wantedData.ditangkap) || 0) + 1
                    await saveDB(wdb)

                    const story = getPatrolCaptureStory()
                    const captureMessage =
                        `╭─❏「 🚔 TERTANGKAP PATROLI 」❏\n` +
                        `│ 👤 Buronan: @${m.sender.split('@')[0]}\n` +
                        `│ 💀 Poin buronan: *${score} poin*\n` +
                        `╰─━━━━━━━━━━━━━━─\n\n` +
                        `${story}\n\n` +
                        `> Kamu masuk di *SEL ${userRPG.sel}*\n` +
                        `> Ditahan selama *${durationText}*.\n` +
                        `> Tebusan: *Rp ${penalty.ransom.toLocaleString('id-ID')}*.`
                    await conn.reply(m.chat, captureMessage, m, { mentions: [m.sender] })
                    botArbitrator.resolve(m.key?.id, this)
                    return
                }
            }
        }

        const senderRPG = global.db?.data?.users?.[m.sender]?.rpg
        if (!senderRpgFreeze && senderRPG?.kidnappedBy) {
            const now = Date.now()
            if (!Number(senderRPG.kidnappedUntil) && senderRPG.kasus === '🕶️ Culik' && senderRPG.penjara) {
                const kidnappedAt = Number(senderRPG.kidnappedAt) || Number(senderRPG.penjara)
                senderRPG.kidnappedAt = kidnappedAt
                senderRPG.kidnappedUntil = kidnappedAt + (Number(senderRPG.lamaPenjara) || 4 * 60 * 60 * 1000)
                senderRPG.penjara = null
                senderRPG.lamaPenjara = 0
                senderRPG.tebusan = 0
                senderRPG.sel = 0
                senderRPG.kasus = null
                const prisonList = global.db.data.penjara
                if (Array.isArray(prisonList)) {
                    global.db.data.penjara = prisonList.filter(jid => jid !== m.sender)
                }
            }
            if (now >= (Number(senderRPG.kidnappedUntil) || 0)) {
                delete senderRPG.kidnappedBy
                delete senderRPG.kidnappedAt
                delete senderRPG.kidnappedUntil
                delete senderRPG.kidnapEscapeAttempt
                delete senderRPG.kidnapEscapeCooldownAt
                await saveDB(loadDB())
            } else if (commandCandidate &&
                commandCandidate.command !== 'kabur' &&
                !isRpgFreezeControlCommand &&
                !isRpgPanelCommand) {
                await this.reply(
                    m.chat,
                    '🚨 Kamu sedang diculik dan tidak dapat menggunakan command lain. Gunakan *.kabur* untuk mencoba melarikan diri.',
                    m
                )
                botArbitrator.resolve(m.key?.id, this)
                return
            }
        }

        // PLUGIN LOADER
        // console.log('[PM BEFORE SEND]', new Date().toISOString(), m.key?.id)
        const ___dirname = path.join(path.dirname(fileURLToPath(import.meta.url)), './plugins')
        for (let name in global.plugins) {
            let plugin = global.plugins[name]
            if (!plugin || plugin.disabled) continue          
            const skipRpgPlugin = shouldSkipRpgPlugin(name, plugin, rpgMaintenanceActive, isOwner)
            const pluginFile = path.basename(name)
            const isRpgPanelPlugin = pluginFile === 'rpg-panelRPG.js' && isRpgPanelCommand
            const skipFrozenRpgPlugin = Boolean(
                senderRpgFreeze &&
                isRpgPlugin(name, plugin) &&
                !isRpgPanelPlugin &&
                pluginFile !== 'rpg-freeze.js'
            )
            const skipFreezeCommandSideEffectPlugin = Boolean(
                isRpgFreezeControlCommand &&
                isRpgPlugin(name, plugin) &&
                pluginFile !== 'rpg-freeze.js'
            )
            if (skipRpgPlugin || skipFrozenRpgPlugin || skipFreezeCommandSideEffectPlugin) continue
            const __filename = join(___dirname, ...name.split('/'))
            if (typeof plugin.all === 'function' && !skipRpgPlugin) {
                try {
                    await plugin.all.call(this, m, {
                        chatUpdate,
                        __dirname: ___dirname,
                        __filename,
                        accessContext: {
                            isOwner,
                            isROwner,
                            isMods,
                            isPrems,
                            isAdmin,
                            isBotAdmin,
                            isGroup: m.isGroup
                        }
                    })
                } catch (e) {
                    console.error(e)
                }
            }
            if (!opts['restrict'] && plugin.tags?.includes('admin') && !plugin.admin) continue
            let _prefix = plugin.customPrefix ? plugin.customPrefix : conn.prefix ? conn.prefix : global.prefix
            let match = (_prefix instanceof RegExp ? [[_prefix.exec(m.text), _prefix]] :
                Array.isArray(_prefix) ? _prefix.map(p => {
                    let re = p instanceof RegExp ? p : new RegExp(str2Regex(p))
                    return [re.exec(m.text), re]
                }) :
                typeof _prefix === 'string' ? [[new RegExp(str2Regex(_prefix)).exec(m.text), new RegExp(str2Regex(_prefix))]] :
                [[[], new RegExp]]
            ).find(p => p[1])

            // plugin.before
            if (typeof plugin.before === 'function' && !skipRpgPlugin) {
                if (await plugin.before.call(this, m, {
                    match, conn: this, participants, groupMetadata, user, bot,
                    isROwner, isOwner, isRAdmin, isAdmin, isBotAdmin, isPrems,
                    chatUpdate, __dirname: ___dirname, __filename
                })) continue
            }

            // Pesan Baileys / bot anomali tanpa prefix/command dilewati dari eksekusi command biasa
            if (m.isBaileys && !commandCandidate) continue

            if (typeof plugin !== 'function') continue

                        if ((usedPrefix = (match[0] || '')[0])) {
                let noPrefix = m.text.replace(usedPrefix, '')
                let [command, ...args] = noPrefix.trim().split` `.filter(v => v)
                if (global.opts['pconlyprem'] && !m.isGroup && !isPrems && !isOwner && !m.fromMe) {
                    this.reply(m.chat, `*╭  〔 Ⓟ ᴘ ʀ ᴇ ᴍ ɪ ᴜ ᴍ  ᴏ ɴ ʟ ʏ 〕*\n> Fitur chat pribadi bot saat ini hanya khusus user *PREMIUM*.\n> Silakan gunakan bot di dalam grup atau hubungi owner untuk upgrade premium.\n*╰───────────────*`, m)
                    return false 
                }
                args = args || []
                let _args = noPrefix.trim().split` `.slice(1)
                let text = _args.join` `
                command = (command || '').toLowerCase()
                let fail = plugin.fail || global.dfail

                let isAccept = plugin.command instanceof RegExp ? plugin.command.test(command) :
                    Array.isArray(plugin.command) ? plugin.command.some(cmd => cmd instanceof RegExp ? cmd.test(command) : cmd === command) :
                    typeof plugin.command === 'string' ? plugin.command === command : false

                if (!isAccept) continue

                m.plugin = name
                if (m.chat in global.db.data.chats || m.sender in global.db.data.users) {
                    let chat = global.db.data.chats[m.chat]
                    let user = global.db.data.users[m.sender]
                    const pluginFile = path.basename(name)
                    if (!['owner-unbanchat.js', 'owner-exec.js', 'owner-exec2.js'].includes(pluginFile) && chat?.isBanned) return
                    if (pluginFile != 'owner-unbanuser.js' && user?.banned) return
                }

                if (plugin.rowner && plugin.owner && !(isROwner || isOwner)) { fail('owner', m, this); continue }
                if (plugin.rowner && !isROwner) { fail('rowner', m, this); continue }
                if (plugin.owner && !isOwner) { fail('owner', m, this); continue }
                if (plugin.mods && !isMods) { fail('mods', m, this); continue }
                if (plugin.premium && !isPrems) { fail('premium', m, this); continue }
                if (plugin.group && !m.isGroup) { fail('group', m, this); continue }

                // Verifikasi segar on-demand jika botAdmin atau admin gagal di grup
                if (m.isGroup && ((plugin.botAdmin && !isBotAdmin) || (plugin.admin && !isAdmin))) {
                    try {
                        const freshMeta = await conn.groupMetadata(m.chat)
                        if (freshMeta && Array.isArray(freshMeta.participants)) {
                            let chatStore = conn.chats?.[m.chat] || (conn.chats[m.chat] = {})
                            chatStore.metadata = freshMeta
                            chatStore.metadataTime = Date.now()
                            if (global.updateGroupMetadataCache) global.updateGroupMetadataCache(m.chat, freshMeta)
                            groupMetadata = freshMeta
                            const refreshed = resolveGroupMembers(conn, freshMeta, m.sender)
                            user = refreshed.user
                            bot = refreshed.bot
                            const refreshedRAdmin = user?.admin === 'superadmin' || user?.isSuperAdmin || false
                            isAdmin = isOwner || refreshedRAdmin || user?.admin === 'admin' || user?.isAdmin || false
                            isBotAdmin = bot?.admin === 'admin' || bot?.admin === 'superadmin' || bot?.isAdmin || bot?.isSuperAdmin || false
                        }
                    } catch (e) {
                        // abaikan jika network error
                    }
                }

                if (plugin.botAdmin && !isBotAdmin) { fail('botAdmin', m, this); continue }
                if (plugin.admin && !isAdmin) { fail('admin', m, this); continue }
                if (plugin.private && m.isGroup) { fail('private', m, this); continue }
                // Game & RPG sekarang bisa dimainkan di private chat maupun grup
                // CEK STATUS PENJARA RPG
                const isRpgPlugin = (plugin.tags && (plugin.tags.includes('rpg') || plugin.tags.includes('pasangan'))) || name.includes('/rpg/') || name.includes('\\rpg\\');
                const isGuildRpgActivity = plugin.tags?.includes('rpg') || name.includes('/rpg/') || name.includes('\\rpg\\');
                if (isRpgPlugin && !isRpgPanelCommand && !isRpgFreezeControlCommand &&
                    !['penjara', 'tebus', 'bebasin', 'penjarain', 'statuspenjara'].includes(command)) {
                    let userRPG = user?.rpg || global.db?.data?.users?.[m.sender]?.rpg;
                    if (userRPG?.penjara) {
                        let now = Date.now();
                        let sisa = Number(userRPG.lamaPenjara || 0) - (now - Number(userRPG.penjara || 0));
                        if (sisa < 60 * 1000) {
                            userRPG.penjara = null;
                            userRPG.lamaPenjara = 0;
                            userRPG.tebusan = 0;
                            userRPG.sel = 0;
                            userRPG.gagalCopet = 0;
                            if (Array.isArray(global.db.data.penjara)) {
                                global.db.data.penjara = global.db.data.penjara.filter(jid => jid !== m.sender);
                            }
                            await saveDB(loadDB());
                            this.reply(m.chat, '✅ Sisa masa tahanan kurang dari satu menit. Kamu langsung bebas dan dapat melanjutkan bermain.', m);
                        } else {
                            const jailTier = BANK_TIERS[Number(userRPG.bankTier)] || BANK_TIERS[0];
                            const hasExclusiveAccess = jailTier.fasilitas.includes('Akses Eksklusif');
                            const blockedByExclusiveAccess = EXCLUSIVE_JAIL_BLOCKED_COMMAND_SET.has(command);
                            if (!hasExclusiveAccess || blockedByExclusiveAccess) {
                            let jam = Math.floor(sisa / 3600000);
                            let menit = Math.floor((sisa % 3600000) / 60000);
                            const accessText = hasExclusiveAccess
                                ? 'Aktivitas RPG seperti mining, memancing, bekerja, dan bertarung diblokir selama di penjara.'
                                : 'Semua akses RPG diblokir selama di penjara.';
                            this.reply(m.chat, `[ 🚔 ]───[ *_AKSES DITOLAK_* ]───✦\n╭ 𖥔 SEL : ${userRPG.sel || 1}\n│ 𖥔 SISA : ${jam}j ${menit}m\n│ 𖥔 TEBUS : Rp ${(userRPG.tebusan || 1000000).toLocaleString('id-ID')}\n│\n│ 𖥔 ❌ ${accessText}\n╰ 𖥔 Minta orang lain ketik *.tebus @kamu* atau tunggu bebas otomatis.`, m);
                            continue;
                            }
                        }
                    }
                }
                if (isRpgPlugin && !isRpgPanelCommand && !isRpgFreezeControlCommand && command !== 'heal') {
                    const userRPG = user?.rpg || global.db?.data?.users?.[m.sender]?.rpg;
                    if (isPlayerDead(userRPG)) {
                        this.reply(m.chat, '💀 Kamu masih mati dan tidak bisa menggunakan fitur RPG. Gunakan *.heal me* terlebih dahulu untuk pulih.', m);
                        continue;
                    }
                }

                // GLOBAL REGISTRATION CHECK
                let isUnreg = !(_user?.registered)
                let allowUnreg = ['daftar', 'unreg', 'verify']
                
                // Jika command membutuhkan unreg (seperti .daftar), atau nama command ada di whitelist
                if (isUnreg && !allowUnreg.includes(command) && !plugin.unreg) {
                    fail('unreg', m, this)
                    continue
                }

                m.isCommand = true
                let xp = 'exp' in plugin ? parseInt(plugin.exp) : 17
                if (xp > 200) { /* console.log("ngecit -_-"); */ }
                else m.exp += xp

                if (plugin.limit && global.db.data.users[m.sender].limit < plugin.limit * 1) {
                    // console.log('[LIMIT HABIS]', new Date().toISOString(), 
                    //     'jid:', m.chat, 
                    //     'limit saat ini:', global.db.data.users[m.sender].limit)
                    this.reply(m.chat, `*╭  〔 ⌬ ʟ ɪ ᴍ ɪ ᴛ  ʜ ᴀ ʙ ɪ ꜱ 〕*\n> Limit harian kamu sudah habis.\n> Tunggu reset limit besok atau ketik *.buylimit* untuk membeli limit.\n*╰───────────────*`, m).catch((err) => console.error('[GAGAL KIRIM PESAN LIMIT HABIS]', err.message))
                    continue
                }

                let extra = {
                    match, usedPrefix, noPrefix, _args, args, command, text, conn: this,
                    participants, groupMetadata, user, bot, isROwner, isOwner, isMods,
                    isRAdmin, isAdmin, isBotAdmin, isPrems, chatUpdate, __dirname: ___dirname, __filename
                }
                if (isGuildRpgActivity) {
                    const commandUser = global.db.data.users[m.sender]
                    if (commandUser) commandUser.lastGuildRpgActivityAt = Date.now()
                }
                const cmdStartTs = Date.now()
                try {
                    const richMod = global.__aveliaRichModule || await import('./lib/aiRichMessage.js')
                    if (typeof richMod.installAutoReactionSocketHooks === 'function') {
                        richMod.installAutoReactionSocketHooks(this)
                    }
                    if (typeof richMod.registerActiveCommandMessage === 'function') {
                        richMod.registerActiveCommandMessage(m)
                    }
                    try {
                        await plugin.call(this, m, extra)
                    } finally {
                        if (typeof richMod.unregisterActiveCommandMessage === 'function') {
                            richMod.unregisterActiveCommandMessage(m)
                        }
                    }
                    syncUserLimit(user)
                    m.limit = m.limit || plugin.limit || false
                    botArbitrator.resolve(m.key?.id, this)

                    // Trigger penanda proses selesai otomatis (Random Audio-Sticker Reaction dari koleksi Owner)
                    // untuk plugin pemrosesan berat (.ssound, stiker, downloader, maker, audio, AI, dll)
                    if (typeof richMod.triggerCompletionStickerReaction === 'function') {
                        const elapsedMs = Date.now() - cmdStartTs
                        richMod.triggerCompletionStickerReaction(this, m, {
                            pluginName: name,
                            command,
                            elapsedMs
                        }).catch(() => {})
                    }
                } catch (e) {
                    // Error occured
                    m.error = e
                    if (e) {
                        const errStr = String(e?.message || e?.stack || e)
                        const isReachoutRestricted = errStr.includes('463') || errStr.includes('reachout') || errStr.includes('account_reachout_restricted')
                        const isRateOverlimit = errStr.includes('rate-overlimit') || errStr.includes('Rate Overlimit')
                        const isConnClosed = errStr.includes('Connection Closed') || e?.output?.statusCode === 428 || e?.data === 428

                        if (isReachoutRestricted) {
                            console.error(chalk.redBright(`🚫 [REACHOUT RESTRICTED / 463] Server menolak pesan ke ${m.chat}. Menghentikan secondary reply untuk mencegah ban loop.`))
                            return
                        }

                        if (isConnClosed) {
                            console.warn(chalk.yellow(`⚠️ [CONNECTION CLOSED / 428] Pesan tidak terkirim karena koneksi WhatsApp terputus atau sedang reconnecting.`))
                            return
                        }

                        console.error(e)

                        let text = format(e)
                        for (let key of Object.values(global.APIKeys))
                            text = text.replace(new RegExp(key, 'g'), '#HIDDEN#')
                        if (e.name && !isReachoutRestricted && !isConnClosed && (this.ws?.isOpen || conn.ws?.isOpen)) {
                            const errorReport = `*🗂️ Plugin:* ${m.plugin}\n*👤 Sender:* ${m.sender}\n*💬 Chat:* ${m.chat}\n*💻 Command:* ${usedPrefix}${command} ${args.join(' ')}\n📄 *Error Logs:*\n\n\`\`\`${text}\`\`\``.trim()
                            const reportTargets = new Set(
                                (Array.isArray(global.owner) ? global.owner : [])
                                    .filter(([number, _, isDeveloper]) => isDeveloper && number)
                                    .map(([number]) => `${number}`.replace(/\D/g, '') + '@s.whatsapp.net')
                            )
                            reportTargets.add(`${global.nomorcoown}@s.whatsapp.net`)
                            for (const jid of reportTargets) {
                                try {
                                    const data = (await conn.onWhatsApp(jid.split('@')[0]))[0] || {}
                                    const reportJid = typeof data.jid === 'string' ? data.jid : jid
                                    if (!data.exists) {
                                        console.warn(`[ERROR REPORT SKIPPED] Recipient is not registered on WhatsApp: ${jid}`)
                                        continue
                                    }
                                    await conn.sendMessage(reportJid, { text: errorReport })
                                } catch (reportError) {
                                    console.error(`[ERROR REPORT DELIVERY FAILED] ${jid}:`, reportError)
                                }
                            }
                        }
                        
                        if (isRateOverlimit) {
                            m.reply('*╭  〔 ⚠ ꜱ ɪ ꜱ ᴛ ᴇ ᴍ  ꜱ ɪ ʙ ᴜ ᴋ 〕*\n> Sistem sedang sibuk (Rate Limit Server WhatsApp).\n> Silakan ulangi perintahmu dalam beberapa detik.\n*╰───────────────*').catch(() => {})
                        } else if (!isConnClosed) {
                            m.reply('*╭  〔 ✕ ɢ ᴀ ɢ ᴀ ʟ 〕*\n> Terjadi kesalahan pada fitur ini.\n> Silakan coba lagi nanti atau laporkan ke owner.\n*╰───────────────*').catch(() => {})
                        }
                    }
                } finally {
                    // m.reply(util.format(_user))
                    if (typeof plugin.after === 'function') {
                        try {
                            await plugin.after.call(this, m, extra)
                        } catch (e) {
                            console.error(e)
                        }
                    }
                }
                break
            }
        }
        if (commandCandidate && !m.plugin) {
            await replyCommandSuggestion(this, m, commandCandidate)
            botArbitrator.resolve(m.key?.id, this)
        }
        // console.log('[PM AFTER SEND]', new Date().toISOString(), m.key?.id)
    } catch (e) {
        console.error(e)
    } finally {
        if (m?.isGroup && m?.key?.id) {
            botArbitrator.resolve(m.key.id, this)
        }
        if (opts['queque'] && m.text) {
            const queque = this.msgqueque
            const index = queque.indexOf(m.id || m.key.id)
            if (index !== -1) queque.splice(index, 1)
        }
        let user, stats = global.db.data.stats
        if (m) {
            if (m.mtype === 'templateButtonReplyMessage') {
                // console.log('[DEBUG BUTTON REPLY RAW]', JSON.stringify(m.message, null, 2))
            }
            if (m.sender && (user = global.db.data.users[m.sender])) {
                user.exp += m.exp
                if (m.limit) {
                    const commandName = String(m.plugin || 'command')
                        .split('/')
                        .pop()
                        .replace(/\.js$/i, '')
                    setUserLimit(user, user.limit - m.limit * 1, `.${commandName}`)
                    if (typeof global.db.write === 'function') await global.db.write()
                }
                const chat = global.db.data.chats?.[m.chat]
                if (user.autolevelup && !(chat && chat.autolevelup === false)) {
                    import('./lib/levelling.js').then(({ checkLevelUp }) => {
                        checkLevelUp(m, this).catch(() => {})
                    }).catch(() => {})
                }
            }

            let stat
            if (m.plugin) {
                let now = +new Date
                if (m.plugin in stats) {
                    stat = stats[m.plugin]
                    if (!isNumber(stat.total)) stat.total = 1
                    if (!isNumber(stat.success)) stat.success = m.error != null ? 0 : 1
                    if (!isNumber(stat.last)) stat.last = now
                    if (!isNumber(stat.lastSuccess)) stat.lastSuccess = m.error != null ? 0 : now
                } else {
                    stat = stats[m.plugin] = {
                        total: 1,
                        success: m.error != null ? 0 : 1,
                        last: now,
                        lastSuccess: m.error != null ? 0 : now
                    }
                }
                stat.total += 1
                stat.last = now
                if (m.error == null) {
                    stat.success += 1
                    stat.lastSuccess = now
                }
            }
        }

        try {
            if (!this.isJadibot && !opts['noprint'] && m.mtype !== 'protocolMessage' && m.mtype !== 'senderKeyDistributionMessage') {
                (await import('./lib/print.js')).default(m, this)
            }
        } catch (e) {
            console.error(e)
        }
        // console.log('[PM END]', new Date().toISOString(), m.key?.id)
    }
}
/**
 * Handle groups participants update
 * @param {import('@whiskeysockets/baileys').BaileysEventMap<unknown>['group-participants.update']} groupsUpdate 
 */
export async function participantsUpdate({ id, participants, action, force = false }) {
    const conn = this
    if (opts['self'])
        return
    // if (id in conn.chats) return // First login will spam
    if (this.isInit)
        return
    if (global.db.data == null)
        await loadDatabase()
    let chat = global.db.data.chats[id] || {}
    let text = ''

    // ARBITRASE: Cegah respon ganda (Welcome/Leave/Promote/Demote) antara Bot Utama & JadiBot
    if (!force && !(await botArbitrator.coordinateGroupEvent(this, id, action, participants))) {
        return
    }

    // REAL-TIME METADATA CACHE UPDATE & INVALIDATION
    try {
        conn.chats = conn.chats || {}
        const chatStore = conn.chats[id] || (conn.chats[id] = {})
        if (chatStore.metadata && Array.isArray(chatStore.metadata.participants)) {
            const decode = (jid) => (conn?.decodeJid ? conn.decodeJid(jid) : jid) || ''
            for (const p of (participants || [])) {
                const pClean = decode(p)
                const pNum = pClean.split('@')[0].split(':')[0].replace(/\D/g, '')
                const found = chatStore.metadata.participants.find(u => {
                    const uClean = decode(u.id || u.jid || u.lid || '')
                    const uNum = uClean.split('@')[0].split(':')[0].replace(/\D/g, '')
                    return (pNum && uNum === pNum) || uClean === pClean || u.id === p || u.lid === p
                })

                if (action === 'promote') {
                    if (found) found.admin = 'admin'
                    else chatStore.metadata.participants.push({ id: p, admin: 'admin' })
                } else if (action === 'demote') {
                    if (found) found.admin = null
                } else if (action === 'add') {
                    if (!found) chatStore.metadata.participants.push({ id: p, admin: null })
                } else if (action === 'remove') {
                    if (found) {
                        chatStore.metadata.participants = chatStore.metadata.participants.filter(u => u !== found)
                    }
                }
            }
        }
        // Invalidate cache metadataTime agar pemanggilan berikutnya langsung sync
        chatStore.metadataTime = 0
        if (global.groupMetadataCache?.has(id)) {
            global.groupMetadataCache.delete(id)
        }
        // Background sync metadata lengkap dari WhatsApp
        conn.groupMetadata(id).then(meta => {
            if (meta) {
                chatStore.metadata = meta
                chatStore.metadataTime = Date.now()
                if (global.updateGroupMetadataCache) global.updateGroupMetadataCache(id, meta)
            }
        }).catch(() => {})
    } catch (errSync) {
        console.warn('[PARTICIPANTS UPDATE SYNC WARN]:', errSync?.message || errSync)
    }

    switch (action) {
    case 'add':
        // Log untuk tracking event add peserta di grup
        console.log(chalk.cyan(`[participantsUpdate:add] Group: ${id}, Participants:`), participants)

        // Cek jika bot sendiri yang baru bergabung / dimasukkan ke grup oleh admin
        {
            const botJid = conn.decodeJid ? conn.decodeJid(conn.user?.id || conn.user?.jid || '') : (conn.user?.id || conn.user?.jid || '')
            const botUserNum = String(botJid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
            const botLid = conn.user?.lid || ''
            const botLidNum = String(botLid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
            const rawUserId = conn.user?.id || ''
            const rawUserJid = conn.user?.jid || ''

            const checkIsBot = (u) => {
                if (!u) return false
                const uNum = String(u || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
                if (botUserNum && uNum === botUserNum) return true
                if (botLidNum && uNum === botLidNum) return true
                if (u === botJid || u === botLid || u === rawUserId || u === rawUserJid) return true
                return false
            }

            const isBotAdded = (participants || []).some(checkIsBot)

            if (isBotAdded) {
                console.log(chalk.green(`🎉 [participantsUpdate] Terdeteksi bot ditambahkan ke grup ${id} oleh admin!`))
                // Picu sapaan perkenalan bot (asinkron agar tidak memblokir event loop)
                sendBotGroupIntro(conn, id).catch(err => console.error('[handler participantsUpdate] sendBotGroupIntro error:', err))

                // Keluarkan bot dari daftar participants agar tidak memicu pesan welcome member baru untuk bot sendiri
                participants = participants.filter(u => !checkIsBot(u))
                if (participants.length === 0) return
            }
        }

        const blacklistedParticipants = participants.filter(participant => isSecurityBlacklisted(id, participant, conn))
        if (blacklistedParticipants.length > 0) {
            await conn.groupParticipantsUpdate(id, blacklistedParticipants, 'remove').catch(error => {
                console.error(`[participantsUpdate] Gagal mengeluarkan blacklist dari ${id}:`, error)
            })
            participants = participants.filter(participant => !blacklistedParticipants.includes(participant))
        }

        await trackSecurityJoin(id, participants, conn)

        if (chat.welcome || force) {
        // 1. Penundaan di latar belakang (Background Staggered Delay)
        // Beri jeda 2.5 detik agar server WhatsApp selesai sinkronisasi member baru
        await new Promise(r => setTimeout(r, 2500))

        // 2. Tarik metadata terbaru secara paksa (Bypass Cache)
        let groupMetadata = await this.groupMetadata(id, true).catch(_ => ({})) || (conn.chats[id] || {}).metadata
        if (groupMetadata && global.updateGroupMetadataCache) global.updateGroupMetadataCache(id, groupMetadata)
        if (global.memoryStore?.groupMetadata) global.memoryStore.groupMetadata[id] = groupMetadata

        const defaultAvatar = 'https://i.pinimg.com/originals/ca/8c/7d/ca8c7de3ae607348b5d3f124eba8a3ee.jpg'
        const welcomeBg = 'https://telegra.ph/file/666ccbfc3201704454ba5.jpg'

        for (let user of participants) {
            try {
                // 3. Resolusi identitas akurat: Phone JID & LID
                let resolvedPhoneJid = user
                let resolvedUserLid = null

                const cleanDigits = (user || '').split('@')[0].split(':')[0].replace(/\D/g, '')
                const foundInGroup = (groupMetadata?.participants || []).find(p => {
                    const pId = p.id || ''
                    const pLid = p.lid || ''
                    const pIdDigits = pId.split('@')[0].split(':')[0].replace(/\D/g, '')
                    const pLidDigits = pLid.split('@')[0].split(':')[0].replace(/\D/g, '')
                    return pId === user || pLid === user || (cleanDigits && (pIdDigits === cleanDigits || pLidDigits === cleanDigits))
                })

                if (foundInGroup) {
                    if (foundInGroup.lid) resolvedUserLid = foundInGroup.lid
                    if (foundInGroup.jid && foundInGroup.jid.endsWith('@s.whatsapp.net')) resolvedPhoneJid = foundInGroup.jid
                    else if (foundInGroup.id && foundInGroup.id.endsWith('@s.whatsapp.net')) resolvedPhoneJid = foundInGroup.id
                }

                if (!resolvedUserLid && user.endsWith('@lid')) resolvedUserLid = user
                if (resolvedPhoneJid.endsWith('@lid')) {
                    if (this.decodeJid) resolvedPhoneJid = this.decodeJid(resolvedPhoneJid)
                    if (resolvedPhoneJid.endsWith('@lid') && global.lids?.[user]) resolvedPhoneJid = global.lids[user]
                    if (resolvedPhoneJid.endsWith('@lid') && global.db?.data?.lids?.[user]) resolvedPhoneJid = global.db.data.lids[user]
                }
                if (!resolvedPhoneJid || !resolvedPhoneJid.endsWith('@s.whatsapp.net')) {
                    const cd = (resolvedPhoneJid || user || '').split('@')[0].split(':')[0].replace(/\D/g, '')
                    if (cd) resolvedPhoneJid = `${cd}@s.whatsapp.net`
                }
                const userNumber = (resolvedPhoneJid || '').split('@')[0].split(':')[0].replace(/\D/g, '')

                // Simpan mapping ke global.lids & global.db
                if (resolvedUserLid && resolvedPhoneJid) {
                    if (!global.lids) global.lids = {}
                    global.lids[resolvedUserLid] = resolvedPhoneJid
                    if (global.db?.data) {
                        if (!global.db.data.lids) global.db.data.lids = {}
                        global.db.data.lids[resolvedUserLid] = resolvedPhoneJid
                        if (global.db.data.users?.[resolvedPhoneJid]) {
                            global.db.data.users[resolvedPhoneJid].lid = resolvedUserLid
                        }
                    }
                }

                // 4. Avatar & Info Profil
                let pp = await this.profilePictureUrl(user, 'image').catch(() => null)
                if (!pp && resolvedPhoneJid !== user) {
                    pp = await this.profilePictureUrl(resolvedPhoneJid, 'image').catch(() => null)
                }
                if (!pp && resolvedUserLid) {
                    pp = await this.profilePictureUrl(resolvedUserLid, 'image').catch(() => null)
                }
                if (!pp) pp = defaultAvatar

                let dbName = global.db?.data?.users?.[resolvedPhoneJid]?.name || global.db?.data?.users?.[user]?.name
                let waName = await this.getName(resolvedPhoneJid || user)
                let username = dbName || (waName && !waName.includes('@lid') ? waName : userNumber)
                let gcname = (await this.getName(id)) || 'Grup'
                let memberCount = groupMetadata?.participants ? groupMetadata.participants.length : '1'
                let groupDesc = groupMetadata?.desc?.toString()?.trim() || ''

                // 5. Cek API Ryzumi dengan batas timeout 3.5s; Jika tidak respons / error, langsung fallback ke PP user asli
                const welcomeUrl = `https://api.ryzumi.net/api/image/welcome?username=${encodeURIComponent(username)}&group=${encodeURIComponent(gcname)}&avatar=${encodeURIComponent(pp)}&bg=${encodeURIComponent(welcomeBg)}&member=${encodeURIComponent(memberCount)}`
                let playerHeaderImage = pp
                let isRyzumiSuccess = false

                try {
                    const controller = new AbortController()
                    const timeoutTimer = setTimeout(() => controller.abort(), 3500)
                    const fetchRes = await fetch(welcomeUrl, { signal: controller.signal })
                    clearTimeout(timeoutTimer)
                    if (fetchRes.ok) {
                        const imgBuf = Buffer.from(await fetchRes.arrayBuffer())
                        if (imgBuf && imgBuf.length > 500) {
                            playerHeaderImage = imgBuf
                            isRyzumiSuccess = true
                        }
                    }
                } catch (errApi) {
                    console.log('[WELCOME] Ryzumi API tidak merespons (timeout/error), langsung gunakan PP user tanpa edit:', errApi?.message)
                }

                if (!isRyzumiSuccess) {
                    playerHeaderImage = pp || defaultAvatar
                }

                // Gambar untuk Penonton (Spectator): Gunakan gambar Welcome Card API (bukan PP mentah)
                const spectatorHeaderImage = playerHeaderImage || pp || defaultAvatar

                // 6. Caption Zen Shinto (Member Baru)
                const descBlock = groupDesc 
                    ? `*╭  〔 ◈ ᴅ ᴇ ꜱ ᴋ ʀ ɪ ᴘ ꜱ ɪ 〕*\n${groupDesc.split('\n').map(l => `*┆* ${l}`).join('\n')}\n*╰───────────────*`
                    : `*╭  〔 ◈ ᴅ ᴇ ꜱ ᴋ ʀ ɪ ᴘ ꜱ ɪ 〕*\n*┆* _Belum ada deskripsi grup._\n*╰───────────────*`

                const playerCaption = `*──  ୨୧ ✧ WELCOME TO GROUP ✧ ୨୧  ──*

> *ようこそ!* (ᴡᴇʟᴄᴏᴍᴇ!)
> (≧◡≦) ♡ Hai @${userNumber}
> Selamat datang di *${gcname}* ✧

*╭  〔 ❖ ɢ ʀ ᴏ ᴜ ᴘ  ɪ ɴ ꜰ ᴏ 〕*
*┆* ⟡ ɢʀᴜᴘ   : *${gcname}*
*┆* ✧ ᴍᴇᴍʙᴇʀ : *${toSmallNum(memberCount)} Member*
*╰───────────────*

*╭  〔 𝜚 ᴊ ɪ ᴋ ᴏ ꜱ ʜ ᴏ ᴜ ᴋ ᴀ ɪ 〕*
*┆* • ɴᴀᴍᴀ   : 
*┆* • ᴜꜱɪᴀ   : 
*┆* • ɢᴇɴᴅᴇʀ : 
*╰───────────────*

${descBlock}

> ｡˚ ⊹ *ᴛᴀᴘ ᴛᴏᴍʙᴏʟ ᴅɪ ʙᴀᴡᴀʜ ᴜɴᴛᴜᴋ ᴍᴇɴᴊᴇʟᴀᴊᴀʜɪ ꜰɪᴛᴜʀ* ⊹ ˚ ｡`.trim()

                // 7. Caption Penonton (Member Grup Lainnya)
                const spectatorCaption = `*──  ୨୧ ✧ MEMBER BARU ✧ ୨୧  ──*

> *おしらせ!* (ᴘᴇɴɢᴜᴍᴜᴍᴀɴ!)
> Ada member baru @${userNumber} telah bergabung ke grup!
> Silakan beri sambutan hangat untuknya ♡`.trim()

                const menuCategories = [
            { header: 'Utama', title: 'Semua Perintah', description: 'Tampilkan seluruh menu bot', id: `${_p}allmenu` },
            { header: 'AI', title: 'AI & ChatBot', description: 'Fitur ChatGPT, Claude, AI Edit, dll', id: `${_p}menuai` },
            { header: 'Anime', title: 'Anime & Wibu', description: 'Fitur Anime, Waifu, Gambar Anime', id: `${_p}menuanime` },
            { header: 'Audio', title: 'Audio & Soundboard', description: '20+ efek suara, VN, sound meme, toaudio', id: `${_p}menuaudio` },
            { header: 'RPG', title: 'Chainsaw Man RPG', description: 'Game RPG Chainsaw Man', id: `${_p}menucsm` },
            { header: 'Downloader', title: 'Pengunduh Media', description: 'Download TikTok, IG, YT, dll', id: `${_p}menudownload` },
            { header: 'Hiburan', title: 'Fitur Hiburan', description: 'Fitur seru-seruan & jokes', id: `${_p}menufun` },
            { header: 'Games', title: 'Mini Games', description: 'Game tebak-tebakan, catur, dll', id: `${_p}menugame` },
            { header: 'Arcade', title: 'In-Bubble Arcade Games', description: 'Game HTML5: GD, Block Blast, Tetris, Mabar', id: `${_p}menuarcade` },
            { header: 'Grup', title: 'Manajemen Grup', description: 'Admin tools & pengaturan grup', id: `${_p}menugroup` },
            { header: 'Informasi', title: 'Informasi Bot', description: 'Info status sistem & bot', id: `${_p}menuinfo` },
            { header: 'Jadibot', title: 'Jadibot (Clone Bot)', description: 'Jadikan nomor WA pribadi sebagai bot', id: `${_p}menujadibot` },
            { header: 'Internet', title: 'Pencarian Web', description: 'Google, Wikipedia, Cuaca, dll', id: `${_p}menuinternet` },
            { header: 'Maker', title: 'Pembuat Gambar', description: 'Canvas maker, logo, quotes', id: `${_p}menumaker` },
            { header: 'Keuangan', title: 'Catatan Keuangan', description: 'Money track & scanner struk', id: `${_p}menumoneytrack` },
            { header: 'Owner', title: 'Khusus Owner', description: 'Perintah kendali owner', id: `${_p}menuowner` },
            { header: 'Hubungan', title: 'Fitur Hubungan', description: 'Pernikahan, pasangan, dll', id: `${_p}menupasangan` },
            { header: 'Quotes', title: 'Quotes & Kata Bijak', description: 'Anime, motivasi, bucin, senja, dll', id: `${_p}menuquotes` },
            { header: 'Random', title: 'Random & Media', description: 'Foto cecan, wallpaper, media acak', id: `${_p}menurandom` },
            { header: 'RPG', title: 'Roleplay Game', description: 'Game RPG petualangan klasik', id: `${_p}menurpg` },
            { header: 'Pencarian', title: 'Pencarian Data', description: 'Search data & scraper', id: `${_p}menusearch` },
            { header: 'Stalker', title: 'Stalker Sosmed', description: 'Stalk akun Instagram, TikTok, dll', id: `${_p}menustalker` },
            { header: 'Stiker', title: 'Pembuat Stiker', description: 'Buat stiker foto, teks, video', id: `${_p}menusticker` },
            { header: 'Alat', title: 'Alat & Utilitas', description: 'Tools pembantu sehari-hari', id: `${_p}menutools` },
            { header: 'Waifu', title: 'Virtual Waifu Anime', description: 'Simulasi & rawat karakter MyAnimeList', id: `${_p}menuwaifu` },
            { header: 'Apresiasi', title: 'Thanks To & Donatur', description: 'Kontributor & daftar donatur bot', id: `${_p}thanksto` }
                ]

                let dualSent = false
                if (typeof this.Button === 'function') {
                    try {
                        // A. Buat Kartu Sambutan Interaktif untuk Member Baru (Pemain) DENGAN GAMBAR
                        let playerBuilt = null
                        try {
                            const btnPlayer = new this.Button(this)
                            btnPlayer.setBody(playerCaption)
                            btnPlayer.setFooter(`${global.namebot || 'Avelia'} • Welcoming Service`)
                            btnPlayer.setImage(playerHeaderImage)
                            
                            btnPlayer.addSelection('✦ PILIH KATEGORI')
                            btnPlayer.makeSection('✦ DAFTAR KATEGORI MENU', 'Populer')
                            for (const cat of menuCategories) {
                                btnPlayer.makeRow(cat.header, cat.title, cat.description, cat.id)
                            }

                            btnPlayer.addReply('❖ Info Owner', '.owner')
                            btnPlayer.addReply('⟡ Donasi', '.donasi')
                            btnPlayer.setContextInfo({
                                mentionedJid: [resolvedPhoneJid]
                            })
                            playerBuilt = await btnPlayer.build(id)
                        } catch (eImg) {
                            console.warn('[WELCOME DUAL] Gambar header pemain gagal, fallback ke tombol bersih:', eImg?.message)
                            const btnPlayerClean = new this.Button(this)
                            btnPlayerClean.setBody(playerCaption)
                            btnPlayerClean.setFooter(`${global.namebot || 'Avelia'} • Welcoming Service`)
                            btnPlayerClean.addSelection('✦ PILIH KATEGORI')
                            btnPlayerClean.makeSection('✦ DAFTAR KATEGORI MENU', 'Populer')
                            for (const cat of menuCategories) {
                                btnPlayerClean.makeRow(cat.header, cat.title, cat.description, cat.id)
                            }
                            btnPlayerClean.addReply('❖ Info Owner', '.owner')
                            btnPlayerClean.addReply('⟡ Donasi', '.donasi')
                            btnPlayerClean.setContextInfo({
                                mentionedJid: [resolvedPhoneJid]
                            })
                            playerBuilt = await btnPlayerClean.build(id)
                        }

                        // B. Buat Pesan Sapaan untuk Penonton DENGAN GAMBAR (Welcome Card API)
                        let spectatorBuilt = null
                        try {
                            const btnSpectator = new this.Button(this)
                            btnSpectator.setBody(spectatorCaption)
                            btnSpectator.setFooter(`${global.namebot || 'Avelia'} • Sapaan Hangat`)
                            btnSpectator.setImage(spectatorHeaderImage)
                            btnSpectator.addReply('✦ Sapa Member', `Halo selamat datang @${userNumber}!`)
                            btnSpectator.addReply('✧ Salam Kenal', `Halo @${userNumber}, salam kenal ya!`)
                            btnSpectator.setContextInfo({
                                mentionedJid: [resolvedPhoneJid]
                            })
                            spectatorBuilt = await btnSpectator.build(id)
                        } catch (eImgSpec) {
                            console.warn('[WELCOME DUAL] Gambar penonton gagal, fallback ke tombol teks:', eImgSpec?.message)
                            const btnSpectatorClean = new this.Button(this)
                            btnSpectatorClean.setBody(spectatorCaption)
                            btnSpectatorClean.setFooter(`${global.namebot || 'Avelia'} • Sapaan Hangat`)
                            btnSpectatorClean.addReply('✦ Sapa Member', `Halo selamat datang @${userNumber}!`)
                            btnSpectatorClean.addReply('✧ Salam Kenal', `Halo @${userNumber}, salam kenal ya!`)
                            btnSpectatorClean.setContextInfo({
                                mentionedJid: [resolvedPhoneJid]
                            })
                            spectatorBuilt = await btnSpectatorClean.build(id)
                        }

                        // C. Kirim 1 PESAN TUNGGAL Dual-Visibility ke Grup (Pure Isolated Sender Key Engine)
                        // Member baru melihat Welcome Card, Member lama melihat Kartu Sapaan!
                        await sendDualGroupMessage(
                            this,
                            id,
                            resolvedPhoneJid || user,
                            playerBuilt.message,
                            spectatorBuilt.message,
                            {
                                contextInfo: { mentionedJid: [resolvedPhoneJid] },
                                phoneJid: resolvedPhoneJid,
                                userLid: resolvedUserLid
                            }
                        )
                        dualSent = true
                    } catch (errDual) {
                        console.warn('[WELCOME DUAL] Gagal kirim dual button:', errDual?.message)
                        dualSent = false
                    }
                }

                // Fallback jika Dual Message gagal
                if (!dualSent) {
                    await this.sendMessage(id, {
                        image: typeof playerHeaderImage === 'string' ? { url: playerHeaderImage } : playerHeaderImage,
                        caption: playerCaption,
                        mentions: [resolvedPhoneJid]
                    }).catch(_ => {
                        this.sendMessage(id, { text: playerCaption, mentions: [resolvedPhoneJid] })
                    })
                }
            } catch (e) {
                console.error('[WELCOME ERROR]:', e)
            }
        }
    }
    break
    case 'remove':
        // Log untuk tracking event remove peserta di grup
        console.log(chalk.yellow(`[participantsUpdate:remove] Group: ${id}, Participants:`), participants)

        // Cek jika bot sendiri yang dikeluarkan atau keluar dari grup
        {
            const botJid = conn.decodeJid ? conn.decodeJid(conn.user?.id || conn.user?.jid || '') : (conn.user?.id || conn.user?.jid || '')
            const botUserNum = String(botJid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
            const botLid = conn.user?.lid || ''
            const botLidNum = String(botLid || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
            const rawUserId = conn.user?.id || ''
            const rawUserJid = conn.user?.jid || ''

            const checkIsBot = (u) => {
                if (!u) return false
                const uNum = String(u || '').split('@')[0].split(':')[0].replace(/[^0-9]/g, '')
                if (botUserNum && uNum === botUserNum) return true
                if (botLidNum && uNum === botLidNum) return true
                if (u === botJid || u === botLid || u === rawUserId || u === rawUserJid) return true
                return false
            }

            const isBotRemoved = (participants || []).some(checkIsBot)
            if (isBotRemoved) {
                console.log(chalk.red(`🚪 [participantsUpdate] Bot dikeluarkan atau keluar dari grup ${id}. Mengabaikan respon goodbye agar tidak memicu error 401/403/ban.`))
                // Bersihkan cache grup lokal karena bot sudah bukan anggota
                if (conn.chats?.[id]) delete conn.chats[id]
                if (global.memoryStore?.groupMetadata?.[id]) delete global.memoryStore.groupMetadata[id]
                if (global.groupMetadataCache?.has(id)) global.groupMetadataCache.delete(id)
                // Hapus bot dari list peserta
                participants = participants.filter(u => !checkIsBot(u))
                if (participants.length === 0) return
            }
        }

            await trackSecurityLeave(id, participants, conn)

        if (chat.welcome || chat.leave || force) {
        let groupMetadata = await this.groupMetadata(id, true).catch(_ => ({})) || (conn.chats[id] || {}).metadata
        const defaultAvatar = 'https://i.pinimg.com/originals/ca/8c/7d/ca8c7de3ae607348b5d3f124eba8a3ee.jpg'
        const leaveBg = 'https://telegra.ph/file/0db212539fe8a014017e3.jpg'

        for (let user of participants) {
            try {
                // 1. Penerjemahan LID -> Nomor / Phone JID
                let resolvedPhoneJid = user
                if (resolvedPhoneJid && resolvedPhoneJid.endsWith('@lid')) {
                    if (this.decodeJid) resolvedPhoneJid = this.decodeJid(resolvedPhoneJid)
                    if (resolvedPhoneJid.endsWith('@lid') && global.lids?.[user]) resolvedPhoneJid = global.lids[user]
                    if (resolvedPhoneJid.endsWith('@lid') && global.db?.data?.lids?.[user]) resolvedPhoneJid = global.db.data.lids[user]
                    if (resolvedPhoneJid.endsWith('@lid')) {
                        const found = (groupMetadata?.participants || []).find(p => p.lid === user || p.id === user)
                        if (found?.jid && found.jid.endsWith('@s.whatsapp.net')) resolvedPhoneJid = found.jid
                        else if (found?.phoneNumber || found?.phone || found?.pn) {
                            const clean = String(found.phoneNumber || found.phone || found.pn).replace(/\D/g, '')
                            if (clean) resolvedPhoneJid = `${clean}@s.whatsapp.net`
                        }
                    }
                }
                if (!resolvedPhoneJid || !resolvedPhoneJid.endsWith('@s.whatsapp.net')) {
                    const cleanDigits = (resolvedPhoneJid || user || '').split('@')[0].split(':')[0].replace(/\D/g, '')
                    if (cleanDigits) resolvedPhoneJid = `${cleanDigits}@s.whatsapp.net`
                }
                const userNumber = (resolvedPhoneJid || '').split('@')[0].split(':')[0].replace(/\D/g, '')

                // 2. Avatar & Info Profil
                let pp = await this.profilePictureUrl(user, 'image').catch(() => null)
                if (!pp && resolvedPhoneJid !== user) {
                    pp = await this.profilePictureUrl(resolvedPhoneJid, 'image').catch(() => null)
                }
                if (!pp) pp = defaultAvatar

                let dbName = global.db?.data?.users?.[resolvedPhoneJid]?.name || global.db?.data?.users?.[user]?.name
                let waName = await this.getName(resolvedPhoneJid || user)
                let username = dbName || (waName && !waName.includes('@lid') ? waName : userNumber)
                let gcname = (await this.getName(id)) || 'Grup'
                let memberCount = groupMetadata?.participants ? groupMetadata.participants.length : '0'

                // 3. API URL Ryzumi Leave dengan Fast Timeout & Direct PP Fallback
                const leaveUrl = `https://api.ryzumi.net/api/image/leave?username=${encodeURIComponent(username)}&group=${encodeURIComponent(gcname)}&avatar=${encodeURIComponent(pp)}&bg=${encodeURIComponent(leaveBg)}&member=${encodeURIComponent(memberCount)}`
                let leaveHeaderImage = pp
                let isLeaveRyzumiSuccess = false

                try {
                    const controller = new AbortController()
                    const timeoutTimer = setTimeout(() => controller.abort(), 3500)
                    const fetchRes = await fetch(leaveUrl, { signal: controller.signal })
                    clearTimeout(timeoutTimer)
                    if (fetchRes.ok) {
                        const imgBuf = Buffer.from(await fetchRes.arrayBuffer())
                        if (imgBuf && imgBuf.length > 500) {
                            leaveHeaderImage = imgBuf
                            isLeaveRyzumiSuccess = true
                        }
                    }
                } catch (errApi) {
                    console.log('[LEAVE] Ryzumi API tidak merespons (timeout/error), langsung gunakan PP user tanpa edit:', errApi?.message)
                }

                if (!isLeaveRyzumiSuccess) {
                    leaveHeaderImage = pp || defaultAvatar
                }

                // 4. Caption Zen Shinto (Goodbye)
                const leaveCaption = `*──  ୨୧ ✧ GOODBYE MEMBER ✧ ୨୧  ──*

> *さようなら!* (ɢᴏᴏᴅʙʏᴇ!)
> (｡•́︿•̀｡) @${userNumber} telah meninggalkan grup.
> Semoga kita dapat bertemu kembali di lain waktu ✧

*╭  〔 ❖ ɢ ʀ ᴏ ᴜ ᴘ  ɪ ɴ ꜰ ᴏ 〕*
*┆* ⟡ ɢʀᴜᴘ   : *${gcname}*
*┆* ✧ ꜱɪꜱᴀ   : *${toSmallNum(memberCount)} Member*
*╰───────────────*`.trim()

                let leaveSent = false
                if (typeof this.Button === 'function') {
                    try {
                        try {
                            const btnLeave = new this.Button(this)
                            btnLeave.setBody(leaveCaption)
                            btnLeave.setFooter(`${global.namebot || 'Avelia'} • Parting Words`)
                            btnLeave.setImage(leaveHeaderImage)
                            btnLeave.addReply('✦ Sampai Jumpa', 'dadah')
                            btnLeave.addReply('❖ Info Owner', '.owner')
                            btnLeave.setContextInfo({
                                mentionedJid: [resolvedPhoneJid]
                            })
                            await btnLeave.send(id)
                        } catch (eImgLeave) {
                            console.warn('[LEAVE BUTTON] Gambar gagal dimuat, fallback ke tombol teks:', eImgLeave?.message)
                            const btnLeaveClean = new this.Button(this)
                            btnLeaveClean.setBody(leaveCaption)
                            btnLeaveClean.setFooter(`${global.namebot || 'Avelia'} • Parting Words`)
                            btnLeaveClean.addReply('✦ Sampai Jumpa', 'dadah')
                            btnLeaveClean.addReply('❖ Info Owner', '.owner')
                            btnLeaveClean.setContextInfo({
                                mentionedJid: [resolvedPhoneJid]
                            })
                            await btnLeaveClean.send(id)
                        }
                        leaveSent = true
                    } catch (errBtn) {
                        console.warn('[LEAVE BUTTON] Gagal kirim button leave:', errBtn?.message)
                        leaveSent = false
                    }
                }

                // Fallback jika button gagal
                if (!leaveSent) {
                    await this.sendMessage(id, {
                        image: typeof leaveHeaderImage === 'string' ? { url: leaveHeaderImage } : leaveHeaderImage,
                        caption: leaveCaption,
                        mentions: [resolvedPhoneJid]
                    }).catch(e => {
                        this.sendMessage(id, { text: leaveCaption, mentions: [resolvedPhoneJid] })
                    })
                }
            } catch (e) {
                console.error('[LEAVE ERROR]:', e)
            }
        }
    }
    break
    case 'promote':
    case 'demote':
        try {
            let statusText = action === 'promote' ? 
                (chat.sPromote || this.spromote || conn.spromote || '@user ```is now Admin```') :
                (chat.sDemote || this.sdemote || conn.sdemote || '@user ```is no longer Admin```')
            
            let text = statusText.replace('@user', '@' + participants[0].split('@')[0])
            if (chat.detect) await this.sendMessage(id, { text, mentions: this.parseMention(text) })
        } catch (e) {
            console.error(e)
        }
        break
    }
}
/**
 * Handler groups update
 * @param {import('@whiskeysockets/baileys').BaileysEventMap<unknown>['groups.update']} groupsUpdate 
 */
export async function groupsUpdate(groupsUpdate) {
    const conn = this
    if (opts['self'])
        return
    for (const groupUpdate of groupsUpdate) {
        const id = groupUpdate.id
        if (!id) continue
        if (!(await botArbitrator.coordinateGroupEvent(this, id, 'groupsUpdate'))) continue
        let chats = global.db.data.chats[id], text = ''
        if (!chats?.detect) continue
        if (groupUpdate.desc) text = (chats.sDesc || this.sDesc || conn.sDesc || '```Description has been changed to```\n@desc').replace('@desc', groupUpdate.desc)
        if (groupUpdate.subject) text = (chats.sSubject || this.sSubject || conn.sSubject || '```Subject has been changed to```\n@subject').replace('@subject', groupUpdate.subject)
        if (groupUpdate.icon) text = (chats.sIcon || this.sIcon || conn.sIcon || '```Icon has been changed to```').replace('@icon', groupUpdate.icon)
        if (groupUpdate.revoke) text = (chats.sRevoke || this.sRevoke || conn.sRevoke || '```Group link has been changed to```\n@revoke').replace('@revoke', groupUpdate.revoke)
        if (groupUpdate.announce == true) text = (chats.sAnnounceOn || this.sAnnounceOn || conn.sAnnounceOn || '*Group has been closed!*')
        if (groupUpdate.announce == false) text = (chats.sAnnounceOff || this.sAnnounceOff || conn.sAnnounceOff || '*Group has been open!*')
        if (groupUpdate.restrict == true) text = (chats.sRestrictOn || this.sRestrictOn || conn.sRestrictOn || '*Group has been all participants!*')
        if (groupUpdate.restrict == false) text = (chats.sRestrictOff || this.sRestrictOff || conn.sRestrictOff || '*Group has been only admin!*')
        if (!text) continue
        this.reply(id, text.trim(), m)
    }
}

global.dfail = (type, m, conn) => {
    let msg = {
        rowner: '*╭  〔 ⚠ ᴀ ᴋ ꜱ ᴇ ꜱ  ᴅ ɪ ᴛ ᴏ ʟ ᴀ ᴋ 〕*\n> Perintah ini khusus untuk *Real Developer Bot*.\n*╰───────────────*',
        owner: '*╭  〔 ⚠ ᴀ ᴋ ꜱ ᴇ ꜱ  ᴅ ɪ ᴛ ᴏ ʟ ᴀ ᴋ 〕*\n> Perintah ini hanya dapat digunakan oleh *Owner Bot*.\n*╰───────────────*',
        mods: '*╭  〔 ⚠ ᴍ ᴏ ᴅ ᴇ ʀ ᴀ ᴛ ᴏ ʀ  ᴏ ɴ ʟ ʏ 〕*\n> Perintah ini hanya untuk *Moderator Bot*.\n*╰───────────────*',
        premium: '*╭  〔 Ⓟ ꜰ ɪ ᴛ ᴜ ʀ  ᴘ ʀ ᴇ ᴍ ɪ ᴜ ᴍ 〕*\n> Fitur ini khusus untuk pengguna *Premium*.\n> Ketik *.sewa* atau hubungi owner untuk upgrade.\n*╰───────────────*',
        group: '*╭  〔 ⟡ ɢ ʀ ᴜ ᴘ  ꜱ ᴀ ᴊ ᴀ 〕*\n> Perintah ini hanya dapat digunakan di dalam grup chat.\n*╰───────────────*',
        private: '*╭  〔 𝜚 ᴄ ʜ ᴀ ᴛ  ᴘ ʀ ɪ ʙ ᴀ ᴅ ɪ 〕*\n> Perintah ini hanya dapat digunakan di private chat (PC).\n*╰───────────────*',
        admin: '*╭  〔 ❖ ᴀ ᴅ ᴍ ɪ ɴ  ꜱ ᴀ ᴊ ᴀ 〕*\n> Perintah ini hanya dapat digunakan oleh *Admin Grup*.\n*╰───────────────*',
        botAdmin: '*╭  〔 ⚙ ʙ ᴏ ᴛ  ʜ ᴀ ʀ ᴜ ꜱ  ᴀ ᴅ ᴍ ɪ ɴ 〕*\n> Jadikan bot sebagai *Admin Grup* terlebih dahulu.\n*╰───────────────*',
        unreg: `*╭  〔 ✦ ʙ ᴇ ʟ ᴜ ᴍ  ᴛ ᴇ ʀ ᴅ ᴀ ꜰ ᴛ ᴀ ʀ 〕*\n> Silakan daftar terlebih dahulu untuk menggunakan fitur bot:\n> › wa.me/${global.nomorbot}?text=.daftar+namamu,umurmu\n\n> _Contoh: wa.me/${global.nomorbot}?text=.daftar+nenel,18_\n*╰───────────────*`,
        restrict: '*╭  〔 ⚠ ʀ ᴇ ꜱ ᴛ ʀ ɪ ᴄ ᴛ ᴇ ᴅ 〕*\n> Fitur restrict belum diaktifkan di chat ini.\n*╰───────────────*',
        disable: '*╭  〔 ✕ ꜰ ɪ ᴛ ᴜ ʀ  ᴅ ɪ ɴ ᴏ ɴ ᴀ ᴋ ᴛ ɪ ꜰ ᴋ ᴀ ɴ 〕*\n> Perintah ini telah dimatikan sementara oleh Owner.\n*╰───────────────*',
    }[type]
    if (msg) return conn.reply(m.chat, msg, m)
}


let file = (typeof global.__filename === 'function') ? global.__filename(import.meta.url, true) : fileURLToPath(import.meta.url)
watchFile(file, async () => {
    unwatchFile(file)
    console.log(chalk.redBright("Update 'handler.js'"))
    if (global.reloadHandler) console.log(await global.reloadHandler())
})

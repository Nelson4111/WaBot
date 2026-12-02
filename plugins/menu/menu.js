import fs from 'fs'
import fetch from 'node-fetch'
import { loadDB } from '../../lib/waifuHelper.js'
import { toPTT } from '../../lib/converter.js'
import { getPasanganHiddenNotice, isPasanganHidden, getUserRelationship } from '../../lib/pasanganHelper.js'

import { getGreeting, getMenuThumbnail } from '../../lib/style.js'
import { getLevelRole } from '../../lib/levelling.js'
import { isPremiumAccount } from '../../lib/rpgPremium.js'
import { replyIfMenuDisabled, sendMenuText } from '../../lib/menu-message.js'

const toSmallNum = (str) => {
    const map = { '0': '𝟶', '1': '𝟷', '2': '𝟸', '3': '𝟹', '4': '𝟺', '5': '𝟻', '6': '𝟼', '7': '𝟽', '8': '𝟾', '9': '𝟿' }
    return String(str).replace(/[0-9]/g, d => map[d] || d)
}

const formatUptime = (sec) => {
    const h = Math.floor(sec / 3600).toString().padStart(2, '0')
    const mi = Math.floor((sec % 3600) / 60).toString().padStart(2, '0')
    const s = Math.floor(sec % 60).toString().padStart(2, '0')
    return `${h}:${mi}:${s}`
}

const formatDuration = (ms) => {
    let seconds = Math.floor(ms / 1000)
    let minutes = Math.floor(seconds / 60)
    let hours = Math.floor(minutes / 60)
    let days = Math.floor(hours / 24)

    if (days > 0) return `${days} Hari`
    if (hours > 0) return `${hours} Jam`
    return `${minutes} Menit`
}

let handler = async (m, { conn, text, usedPrefix: _p, command, isOwner, isROwner, isMods, isAdmin, isBotAdmin, isPrems }) => {
  // Jika user mengetik .help <nama_fitur / kata_kunci> (atau .? <fitur>),
  // ambil tutorial & penjelasan langsung dari file plugin terkait (Single Source of Truth)!
  if (text && text.trim() && /^(help|\?|menu)$/i.test(command)) {
    const query = text.trim()
    // Jangan intercept jika argumennya adalah sub-menu kategori yang ditangani plugin lain
    if (!/^(all|utama|main)$/i.test(query)) {
      const { pluginKnowledgeIndex } = await import('../../lib/ai/knowledge/PluginKnowledgeIndex.js')
      const helpCard = pluginKnowledgeIndex.formatHelpLookupResponse(query, _p, {
        isOwner, isROwner, isMods, isAdmin, isBotAdmin, isPrems, isGroup: m.isGroup
      })
      if (helpCard) {
        return m.reply(helpCard)
      }
    }
  }

  if (await replyIfMenuDisabled(conn, m)) return

  let name = m.pushName || await conn.getName(m.sender)
  
  let wib = new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' })
  let d = new Date(wib)
  let locale = 'id-ID'
  let tanggal = d.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })
  let hari = d.toLocaleDateString(locale, { weekday: 'long' })
  let jam = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })

  const hour = d.getHours()
  let greetingWaktu = 'ꜱᴇʟᴀᴍᴀᴛ ᴍᴀʟᴀᴍ'
  if (hour >= 4 && hour < 11) greetingWaktu = 'ꜱᴇʟᴀᴍᴀᴛ ᴘᴀɢɪ'
  else if (hour >= 11 && hour < 15) greetingWaktu = 'ꜱᴇʟᴀᴍᴀᴛ ꜱɪᴀɴɢ'
  else if (hour >= 15 && hour < 18) greetingWaktu = 'ꜱᴇʟᴀᴍᴀᴛ ꜱᴏʀᴇ'

  let users = global.db.data.users || {}
  let user = users[m.sender] || {}
  const wdb = loadDB()
  const persistedUser = wdb.users?.[m.sender] || users[m.sender] || {}
  const uang = wdb.money?.[m.sender] || 0
  let { limit = 0, role = 'User', premiumTime = 0, pasangan = [] } = user
  let prems = isPremiumAccount(user) ? 'ᴘʀᴇᴍɪᴜᴍ Ⓟ' : 'ꜰʀᴇᴇ Ⓛ'
  const pasanganHidden = isPasanganHidden(persistedUser) || isPasanganHidden(user)

  const owners = (global.owner || []).map(v => (Array.isArray(v) ? v[0] : v).replace(/\D/g, '') + '@s.whatsapp.net')
  const senderNumber = m.sender.split('@')[0]
  let displayRole = 'Pendatang'
  if (owners.some(o => o.includes(senderNumber))) {
    displayRole = 'Owner ❖'
  } else if (user.isCoOwner) {
    displayRole = 'Co-Owner ✦'
  } else {
    displayRole = getLevelRole(user.level || 0)
  }

  const rel = getUserRelationship(m.sender)
  let partnerDisplay = rel.menuDisplay

  // Ambil Top 3 Donatur secara dinamis
  let topDonors = Object.entries(users)
      .filter(([_, data]) => data.totalDonasi > 0)
      .sort((a, b) => b[1].totalDonasi - a[1].totalDonasi)
      .slice(0, 3)

  let donorText = ''
  let donorMentions = []
  if (topDonors.length > 0) {
      donorText = topDonors.map(([jid, data], i) => {
          let nameDisplay = ''
          if (data.namaDonasi) {
            nameDisplay = `*${data.namaDonasi}*`
          } else {
            nameDisplay = `@${jid.split('@')[0]}`
            donorMentions.push(jid)
          }
          return `*┆* ⟡ *${toSmallNum(i + 1)}.* ${nameDisplay} : *Rp ${toSmallNum(data.totalDonasi.toLocaleString('id-ID'))}*`
      }).join('\n')
  } else {
      donorText = `*┆* ⟡ *Ketik ${_p}donasi untuk mendukung bot!*`
  }

  let videoMenu = 'https://c.termai.cc/v174/zFX'
  try {
    if (fs.existsSync('./media/menu.json')) {
      const listMenu = JSON.parse(fs.readFileSync('./media/menu.json'))
      if (Array.isArray(listMenu) && listMenu.length > 0) {
        videoMenu = listMenu[Math.floor(Math.random() * listMenu.length)]
      }
    }
  } catch (e) {
    videoMenu = 'https://c.termai.cc/v174/zFX'
  }

  let audioMenu = 'https://c.termai.cc/a100/hMW4'
  try {
    if (fs.existsSync('./media/music.json')) {
      const listMusic = JSON.parse(fs.readFileSync('./media/music.json'))
      if (Array.isArray(listMusic) && listMusic.length > 0) {
        audioMenu = listMusic[Math.floor(Math.random() * listMusic.length)]
      }
    }
  } catch {
    audioMenu = 'https://c.termai.cc/a100/hMW4'
  }

  let greeting = getGreeting(name, d.getHours())

  let header = `*──  ୨୧ ✧ ${global.namebot.toUpperCase()} ✧ ୨୧  ──*

> *こんにちわ!* (ʜᴇʟʟᴏ!)
> ${greetingWaktu} *${name}* ♡
> ${greeting}`

  let userCard = `*╭  〔 𝜚 ᴜ ꜱ ᴇ ʀ 〕*
*┆* ⟡ ɴᴀᴍᴀ     : *${name}*
*┆* ✧ ʟᴇᴠᴇʟ    : *Lv.${toSmallNum(user.level || 0)} (${displayRole}) ㋡*
*┆* ✦ ꜱᴛᴀᴛᴜꜱ   : *${prems}*
*┆* ⌬ ʟɪᴍɪᴛ    : *${toSmallNum(limit)}*
*┆* ❖ ꜱᴀʟᴅᴏ    : *Rp ${toSmallNum(uang.toLocaleString('id-ID'))}*
*┆* ᰔ ᴘᴀꜱᴀɴɢᴀɴ : *${partnerDisplay}*
*╰───────────────*`

  let topDonorsCard = `*╭  〔 ❖ ᴛ ᴏ ᴘ  ᴅ ᴏ ɴ ᴀ ᴛ ᴜ ʀ 〕*
${donorText}
*╰───────────────*`

  let botCard = `*╭  〔 ⚙ ꜱ ʏ ꜱ ᴛ ᴇ ᴍ 〕*
*┆* ⟡ ʙᴏᴛ         : *${global.namebot}*
*┆* ◈ ᴠᴇʀꜱɪ       : *v${toSmallNum(global.versi || '4.0.0')}*
*┆* ✧ ᴄʀᴇᴀᴛᴏʀ     : *${global.author || 'Nenel'}*
*┆* ⧗ ᴜᴘᴛɪᴍᴇ      : *${toSmallNum(formatUptime(process.uptime()))}*
*┆* 𖦹 ᴍᴏᴅᴇ        : *Public*
*┆* ✦ ᴛᴏᴛᴀʟ ꜰɪᴛᴜʀ : *${toSmallNum(Object.keys(global.plugins || {}).length || 750)}+*
*╰───────────────*`

  let aboutCard = `*╭  〔 ⏱ ᴡ ᴀ ᴋ ᴛ ᴜ 〕*
*┆* ⟡ ʜᴀʀɪ    : *${hari}*
*┆* ◈ ᴛᴀɴɢɢᴀʟ : *${toSmallNum(tanggal)}*
*┆* ✧ ᴊᴀᴍ     : *${toSmallNum(jam)} ᴡɪʙ*
*╰───────────────*`

  let notesBlock = `> Ⓟ = ᴘʀᴇᴍɪᴜᴍ   •   Ⓛ = ʟɪᴍɪᴛ
> ｡˚ ⊹ *ᴛᴀᴘ ᴛᴏᴍʙᴏʟ ᴅɪ ʙᴀᴡᴀʜ ᴜɴᴛᴜᴋ ᴘɪʟɪʜ ᴋᴀᴛᴇɢᴏʀɪ* ⊹ ˚ ｡`

  let caption = [header, userCard, topDonorsCard,botCard, aboutCard, notesBlock].join('\n\n')
  let footer = `${global.namebot} • Versi ${toSmallNum(global.versi || '4.0.0')}`

  let listButton = {
    name: 'single_select',
    buttonParamsJson: JSON.stringify({
      title: '✦ PILIH KATEGORI',
      sections: [
        {
          title: '✦ DAFTAR KATEGORI MENU',
          highlight_label: 'Populer',
          rows: [
            { header: 'Utama', title: 'Semua Perintah', description: 'Tampilkan seluruh menu bot', id: `${_p}allmenu` },
            { header: 'Update', title: 'Info Pembaruan (News)', description: 'Stiker suara, PTV video bulat, teks sekali lihat', id: `${_p}news` },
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
            { header: 'Stiker', title: 'Pembuat Stiker', description: 'Stiker foto, video, & stiker bersuara (.ssound)', id: `${_p}menusticker` },
            { header: 'Alat', title: 'Alat & Utilitas', description: 'Video bulat (.ptv), teks sekali lihat (.vo), dll', id: `${_p}menutools` },
            { header: 'Waifu', title: 'Virtual Waifu Anime', description: 'Simulasi & rawat karakter MyAnimeList', id: `${_p}menuwaifu` },
            { header: 'Apresiasi', title: 'Thanks To & Donatur', description: 'Kontributor & daftar donatur bot', id: `${_p}thanksto` }
          ]
        }
      ]
    })
  }

  let mentions = [...new Set([m.sender, ...donorMentions, ...rel.mentions])]

  let contextInfo = {
    mentionedJid: mentions,
    forwardingScore: 1,
    isForwarded: true,
    forwardedNewsletterMessageInfo: {
      newsletterName: `「 ${global.namebot} 」`,
      newsletterJid: global.ch
    }
  }

  const menuThumb = await getMenuThumbnail('./media/avelia_intro.jpg')

  try {
    let sent = false
    if (typeof conn.ButtonV2 === 'function') {
      try {
        const btn = new conn.ButtonV2(conn)
        btn.setTitle(`✦ ${global.namebot.toUpperCase()}`)
        btn.setSubtitle('ᴡʜᴀᴛꜱᴀᴘᴘ ᴍᴜʟᴛɪ-ᴅᴇᴠɪᴄᴇ ᴀꜱꜱɪꜱᴛᴀɴᴛ')
        btn.setBody(caption)
        btn.setFooter(footer)
        if (menuThumb) btn.setRawThumbnail(menuThumb)

        // 1. Tombol List Kategori Dropdown
        btn.addRawButton({
          buttonId: 'menu_select',
          buttonText: { displayText: '✦ PILIH KATEGORI' },
          type: 1,
          nativeFlowInfo: {
            name: 'single_select',
            paramsJson: listButton.buttonParamsJson
          }
        })

        // 2. Tombol Quick Reply Owner & Donasi
        btn.addButton('❖ Info Owner', `${_p}owner`)
        btn.addButton('⟡ Donasi', `${_p}donasi`)

        if (contextInfo) {
          btn.setContextInfo(contextInfo)
        }

        await btn.send(m.chat)
        sent = true
      } catch (errBtnV2) {
        console.error('[ButtonV2 menu.js error]:', errBtnV2?.message || errBtnV2)
        sent = false
      }
    }

    if (!sent) {
      await sendMenuText(conn, m.chat, caption, { quoted: m, contextInfo, mentions })
    }

    // Send Background Voice Note
    if (audioMenu) {
      try {
        const res = await fetch(audioMenu)
        const contentType = res.headers.get('content-type') || ''
        if (res.ok && !contentType.includes('text/html')) {
          const rawBuffer = Buffer.from(await res.arrayBuffer())
          if (rawBuffer && rawBuffer.length > 2000) {
            await conn.sendFile(m.chat, rawBuffer, 'menu.opus', '', m, 1, { mimetype: 'audio/mp4', ptt: true })
          }
        }
      } catch (errAudio) {
        console.error('Failed to send menu VN:', errAudio?.message || errAudio)
      }
    }
  } catch (e) {
    await sendMenuText(conn, m.chat, caption, { quoted: m, mentions })
  }
}

handler.help = ['menu', 'help [nama_fitur]']
handler.tags = ['main']
handler.desc = 'Menampilkan menu utama bot atau mencari panduan tutorial lengkap dari suatu fitur/command (contoh: .help ssound atau .help sticker).'
handler.tutorial = [
  'Ketik .menu untuk membuka daftar menu utama',
  'Ketik .help <nama_command> (contoh: .help ssound) untuk melihat fungsi & tutorial cara pakai fitur tertentu',
  'Ketik .help <topik> (contoh: .help stiker suara) untuk mencari fitur yang mendekati'
]
handler.command = /^(menu|help|\?)$/i
handler.limit = false

export default handler

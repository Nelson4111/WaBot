import { isSuspendedOwnerNumber } from './ownerAccess.js'

export const PATROL_CAPTURE_STORIES = Object.freeze([
  '🚓 Sirene patroli terdengar dari kejauhan. Polisi mengepung lokasi dan memborgolmu.',
  '👮 Seorang petugas mengenali wajahmu dari daftar buronan. Kamu tertangkap saat lengah.',
  '🚨 Laporan warga masuk ke kantor polisi. Petugas datang dan mengamankanmu.',
  '📹 Kamera keamanan merekam aktivitasmu. Polisi melacak lokasi dan menangkapmu.',
  '🕵️ Polisi menyamar sebagai warga biasa, mengikutimu diam-diam, lalu melakukan penangkapan.',
  '🚓 Mobil patroli berhenti tepat di dekatmu. Beberapa petugas langsung turun dan menangkapmu.',
  '👮 Petugas patroli melihat gerak-gerik mencurigakanmu dan memutuskan untuk memeriksa identitasmu.',
  '🚨 Jalanan mendadak dipenuhi polisi. Kamu tidak punya cukup waktu untuk melarikan diri.',
  '📻 Petugas menerima informasi tentang keberadaanmu melalui radio patroli dan segera mendatangimu.',
  '🔦 Senter polisi menyorot ke arahmu di tengah malam. Kamu ketahuan bersembunyi.',
  '🚔 Patroli rutin berubah menjadi pengejaran setelah petugas menyadari siapa dirimu.',
  '👮 Polisi menghentikanmu untuk pemeriksaan. Setelah mencocokkan identitas, kamu langsung diborgol.',
  '📋 Namamu tercatat dalam laporan kepolisian. Seorang petugas mengenalinya saat patroli.',
  '🚨 Suara peluit polisi terdengar dari belakang. Saat menoleh, beberapa petugas sudah mengepungmu.',
  '📹 Rekaman kamera jalan membantu polisi menemukan lokasimu. Penangkapan dilakukan beberapa saat kemudian.',
  '🕵️ Seorang petugas mengikutimu dari kejauhan tanpa kamu sadari. Begitu berada di tempat sepi, ia memanggil bala bantuan.',
  '🚓 Patroli melewati tempat persembunyianmu dan menemukanmu secara tidak sengaja.',
  '👮 Seorang polisi meminta bantuan setelah mencurigai gerak-gerikmu. Dalam hitungan menit, kamu dikepung.',
  '🚨 Pos pemeriksaan didirikan mendadak. Kamu terjebak ketika mencoba melewati jalan tersebut.',
  '📻 Informasi tentangmu tersebar melalui radio polisi. Petugas terdekat langsung bergerak menuju posisimu.',
  '🔎 Polisi melakukan pemeriksaan area dan menemukan jejak yang mengarah langsung kepadamu.',
  '🚔 Dua mobil patroli datang dari arah berbeda. Jalan keluar sudah tertutup sebelum kamu sempat kabur.',
  '👮 Petugas melihatmu mencoba menghindari patroli dan langsung mengejar sampai akhirnya menangkapmu.',
  '📹 Kamera di sebuah toko menangkap wajahmu. Polisi menggunakan rekaman itu untuk melacak keberadaanmu.',
  '🚨 Alarm keamanan berbunyi dan menarik perhatian patroli terdekat. Kamu langsung menjadi sasaran pemeriksaan.',
  '🕵️ Polisi berpura-pura tidak mengenalimu, lalu meminta bantuan lewat radio sebelum melakukan penangkapan.',
  '🚓 Patroli mendadak berhenti di depan tempatmu berada. Beberapa petugas keluar dan mengamankan area.',
  '👮 Pemeriksaan rutin berubah menjadi penangkapan setelah data identitasmu muncul dalam sistem kepolisian.',
  '🔦 Petugas menyisir gang sempit dan menemukanmu bersembunyi di balik sebuah bangunan.',
  '🚨 Seorang warga melaporkan keberadaanmu. Tidak lama kemudian, polisi tiba di lokasi.',
  '📋 Petugas membawa foto buronan dan mencocokkannya dengan wajahmu. Identitasmu akhirnya terbongkar.',
  '🚔 Kamu melihat lampu mobil patroli dari kejauhan, tetapi jalan di belakangmu sudah dijaga petugas lain.',
  '👮 Polisi menghentikan langkahmu dengan perintah tegas. Setelah pemeriksaan singkat, tanganmu langsung diborgol.',
  '📻 Petugas patroli menerima peringatan tentang buronan di sekitar area. Mereka segera memperketat penjagaan.',
  '🚓 Saat sedang berjalan santai, kamu tiba-tiba mendengar sirene berhenti tepat di belakangmu.',
  '🕵️ Seorang polisi berhasil membuntutimu sejak beberapa blok sebelumnya tanpa menarik perhatianmu.',
  '📹 Gerakanmu terekam oleh kamera keamanan di persimpangan. Polisi langsung mempersempit pencarian.',
  '🚨 Patroli mengadakan penyisiran di kawasan tersebut. Kamu ditemukan sebelum sempat berpindah tempat.',
  '👮 Petugas memeriksa orang-orang di sekitar lokasi. Saat giliranmu tiba, identitasmu langsung dikenali.',
  '🚔 Sebuah mobil patroli memotong jalanmu. Dua petugas turun dan memintamu mengangkat tangan.',
  '🔎 Polisi menemukan barang bukti yang mengarah kepadamu saat melakukan pemeriksaan di sekitar lokasi.',
  '📻 Namamu terdengar melalui radio komunikasi petugas. Polisi terdekat langsung mengejar posisimu.',
  '🚨 Lampu merah dan biru memenuhi jalan. Kamu sadar bahwa pengepungan polisi sudah dimulai.',
  '👮 Petugas yang sedang berpatroli melihat wajahmu dan segera meminta bantuan untuk melakukan penangkapan.',
  '🚓 Kamu mencoba berbaur dengan kerumunan, tetapi seorang petugas berhasil mengenalimu.',
  '📹 Kamera pengawas merekam rute perjalananmu. Polisi menunggu di titik yang kemungkinan akan kamu lewati.',
  '🕵️ Polisi mengatur penyamaran dan memancingmu keluar dari tempat persembunyian sebelum akhirnya menangkapmu.',
  '🚨 Panggilan darurat membuat beberapa unit patroli bergerak ke area tersebut. Salah satunya menemukanmu.',
  '👮 Setelah mengecek data di lapangan, petugas memastikan identitasmu dan langsung melakukan penangkapan.',
  '🚔 Pelarianmu berakhir ketika mobil patroli muncul di ujung jalan dan beberapa petugas mengepung dari belakang.'
])

export const PATROL_EXEMPT_COMMANDS = new Set([
  'rpg', 'rpgstat', 'rpgstats', 'cooldown', 'cd', 'inv', 'inventory', 'gudang',
  'guide', 'caramain', 'rpghelp', 'tutorialrpg', 'panduanrpg',
  'buronan', 'mostwanted', 'topkriminal', 'dpo', 'penjara', 'tebus',
  'bank', 'tabung', 'money', 'uang', 'listguild', 'toprpg', 'topyt', 'rankyt',
  'rh', 'rehabilitasi'
])

const PATROL_EXEMPT_RSHIP_ACTIONS = new Set([
  'cd', 'cooldown', 'guide', 'panduan', 'command', 'commands', 'cmd',
  'mantan', 'makam', 'harem', 'status', 'fitur', 'detail', 'list'
])

const PATROL_EXEMPT_PET_ACTIONS = new Set([
  'list', 'lb', 'status', 'shop', 'guide', 'command', 'commands', 'cmd'
])

const PATROL_ACTIVE_GUILD_ACTIONS = new Set([
  'create', 'donate', 'join', 'leave', 'kick', 'party', 'pesta',
  'latihan', 'training', 'war'
])

export function isPatrolExemptCommand(command, args = [], context = {}) {
  const normalizedCommand = String(command || '').trim().toLowerCase()
  const normalizedArgs = (Array.isArray(args) ? args : String(args || '').split(/\s+/))
    .map(argument => String(argument).trim().toLowerCase())
    .filter(Boolean)
  const [action, detail] = normalizedArgs

  if (PATROL_EXEMPT_COMMANDS.has(normalizedCommand)) return true

  if (normalizedCommand === 'misiguild') {
    return !/^\d+$/.test(action || '')
  }

  if (normalizedCommand === 'guildshop') return normalizedArgs.length === 0
  const hasWarTarget = Boolean(context.hasMention || context.hasQuotedMessage)
  if (normalizedCommand === 'guildwar') return normalizedArgs.length === 0 && !hasWarTarget

  if (normalizedCommand === 'guild') {
    if (!action) return true
    if (action === 'misi' || action === 'mission') {
      return !/^\d+$/.test(detail || '')
    }
    if (action === 'loot') return !['take', 'collect'].includes(detail)
    if (action === 'storage') return !['add', 'take'].includes(detail)
    if (action === 'shop') return normalizedArgs.length < 2
    if (action === 'war') return normalizedArgs.length < 2 && !hasWarTarget
    return !PATROL_ACTIVE_GUILD_ACTIONS.has(action)
  }

  if (normalizedCommand === 'job') {
    return !action || ['list', 'l', 'change', 'ubah', 'rename'].includes(action)
  }

  if (normalizedCommand === 'kerja' || normalizedCommand === 'work') {
    return ['list', 'l', 'change', 'ubah', 'rename'].includes(action)
  }

  if (normalizedCommand === 'pet') {
    if (!action || PATROL_EXEMPT_PET_ACTIONS.has(action)) return true
    return action === 'dispatch' && detail === 'info'
  }

  if (normalizedCommand === 'rship') {
    if (!action || PATROL_EXEMPT_RSHIP_ACTIONS.has(action)) return true
    return (action === 'gift' || action === 'anak') && detail === 'list'
  }

  return false
}

export const PATROL_RESTRICTED_CRIME_COMMANDS = new Set([
  'copet', 'begal', 'rampok', 'jarah', 'culik', 'bunuh', 'kill', 'fitnah', 'nipu', 'menipu'
])

export const PATROL_RESTRICTED_RSHIP_ACTIONS = new Set(['kill', 'santet', 'all'])

export function getPatrolCaptureStory() {
  return PATROL_CAPTURE_STORIES[Math.floor(Math.random() * PATROL_CAPTURE_STORIES.length)]
}

function getAccessEntries(accessList) {
  if (Array.isArray(accessList)) {
    return accessList.flatMap(entry => Array.isArray(entry) ? entry.slice(0, 1) : [entry])
  }
  if (accessList && typeof accessList === 'object') {
    return Object.entries(accessList).filter(([, enabled]) => enabled).map(([jid]) => jid)
  }
  return accessList ? [accessList] : []
}

function getNormalizedIds(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (!raw) return []
  const base = raw.split('@')[0].split(':')[0]
  const digits = base.replace(/\D/g, '')
  return [...new Set([raw, base, digits].filter(Boolean))]
}

export function hasRpgPanelAccess(sender, isOwner = false) {
  if (isSuspendedOwnerNumber(sender)) return false
  if (isOwner) return true

  const resolvedSender = global.lids?.[sender] || global.db?.data?.lids?.[sender] || sender
  const senderIds = new Set([...getNormalizedIds(sender), ...getNormalizedIds(resolvedSender)])
  const accessEntries = [
    ...getAccessEntries(global.rpgPanelUsers),
    ...getAccessEntries(global.rpgPanelVoiceAccess)
  ]

  return accessEntries.some(entry =>
    getNormalizedIds(entry).some(id => senderIds.has(id))
  )
}


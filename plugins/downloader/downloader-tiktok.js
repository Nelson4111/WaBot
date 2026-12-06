// downloader tiktok - mendukung Video MP4, Foto Tunggal, Slide Foto, dan Live Photo secara akurat
import axios from 'axios'
import * as cheerio from 'cheerio'
import crypto from 'crypto'
import { fileTypeFromBuffer } from 'file-type'
import sharp from 'sharp'
import * as Baileys from '@whiskeysockets/baileys'
import * as Elaina from '@rexxhayanasi/elaina-baileys'
import { status, toSmallNum } from '../../lib/style.js'

const generateWAMessage = Elaina.generateWAMessage || Baileys.generateWAMessage
const generateWAMessageFromContent = Elaina.generateWAMessageFromContent || Baileys.generateWAMessageFromContent
const jidNormalizedUser = Elaina.jidNormalizedUser || Baileys.jidNormalizedUser

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

// Cache sementara token s_tt SSSTik agar tidak fetch homepage terus-menerus
let _ssstikTokenCache = { token: null, fetchedAt: 0 }

// ─── UTIL: Klasifikasi URL (Audio / Image / Video) ──────────────────────────
export function isAudioUrl(url = '') {
  const s = String(url || '').toLowerCase()
  if (!s) return false
  return (
    /mime_type=audio/i.test(s) ||
    /\/ssstik\/m\//i.test(s) ||
    /\.(mp3|m4a|ogg|aac|wav)(\?|$)/i.test(s) ||
    /ies-music\.tiktokcdn/i.test(s) ||
    /\/obj\/tiktok-obj\/[^/?]+\.mp3/i.test(s)
  )
}

export function isImageUrl(url = '') {
  const s = String(url || '').toLowerCase()
  if (!s) return false
  return (
    /photomode-image|photomode-2k|photomode/i.test(s) ||
    /mime_type=image/i.test(s) ||
    /\.(jpe?g|png|webp|heic|avif|gif)(\?|$)/i.test(s)
  )
}

export function isVideoUrl(url = '') {
  const s = String(url || '').toLowerCase()
  if (!s) return false
  if (isAudioUrl(s) || isImageUrl(s)) return false
  return (
    /mime_type=video/i.test(s) ||
    /\.(mp4|mov|webm|mkv)(\?|$)/i.test(s) ||
    /\/video\/tos\//i.test(s) ||
    /\/play\//i.test(s)
  )
}

/**
 * Decode JWT payload dari SnapCDN (tikvideo.app) untuk membaca filename & URL asli
 */
export function decodeSnapCdnToken(href = '') {
  try {
    const match = String(href).match(/[?&]token=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)
    if (!match) return null
    const payload = JSON.parse(Buffer.from(match[1].split('.')[1], 'base64url').toString('utf8'))
    return {
      url: typeof payload.url === 'string' ? payload.url : null,
      filename: typeof payload.filename === 'string' ? payload.filename : ''
    }
  } catch {
    return null
  }
}

/**
 * Klasifikasikan jenis media utama dari hasil ekstraksi provider
 */
export function classifyTikTokMedia({ play = null, items = null, images = null } = {}) {
  const normalizedItems = Array.isArray(items) && items.length > 0
    ? items
    : (Array.isArray(images) && images.length > 0
        ? images.map(url => ({
            type: isVideoUrl(url) ? 'video' : 'image',
            isLivePhoto: isVideoUrl(url),
            url,
            imageUrl: isVideoUrl(url) ? null : url,
            videoUrl: isVideoUrl(url) ? url : null
          }))
        : null)

  if (normalizedItems && normalizedItems.length > 0) {
    const hasVideoSlide = normalizedItems.some(i => i.type === 'video' || i.isLivePhoto)
    const hasImageSlide = normalizedItems.some(i => i.type === 'image' && !i.isLivePhoto)
    if (hasVideoSlide && hasImageSlide) return { mediaType: 'mixed_slide', items: normalizedItems }
    if (hasVideoSlide) return { mediaType: 'live_photo', items: normalizedItems }
    return { mediaType: 'photo', items: normalizedItems }
  }

  if (play) {
    if (isImageUrl(play)) {
      return {
        mediaType: 'photo',
        items: [{ type: 'image', isLivePhoto: false, url: play, imageUrl: play, videoUrl: null }]
      }
    }
    return { mediaType: 'video', items: null }
  }

  return { mediaType: 'unknown', items: null }
}

// ─── UTIL: Download Buffer & Deteksi Tipe Media Asli (Header + Magic Bytes) ──
async function downloadBuffer(url, referer = '') {
  const resp = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 60000,
    maxContentLength: 100 * 1024 * 1024, // max 100MB
    headers: {
      'User-Agent': DEFAULT_UA,
      'Referer': referer || 'https://www.tiktok.com/',
      'Accept': '*/*',
      'Accept-Encoding': 'gzip, deflate, br',
      'Connection': 'keep-alive'
    }
  })
  return Buffer.from(resp.data)
}

/**
 * Deteksi tipe biner nyata (image / video / audio / invalid) dari Buffer + HTTP Content-Type
 */
export async function detectBufferMediaType(buffer, contentType = '', sourceUrl = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { kind: 'invalid', mime: 'application/octet-stream', ext: '' }
  }

  const ct = String(contentType || '').split(';')[0].trim().toLowerCase()
  const detected = await fileTypeFromBuffer(buffer).catch(() => null)
  const mime = (detected?.mime || ct || '').toLowerCase()
  const ext = detected?.ext || ''

  // Tolak halaman error HTML / JSON yang menyamar jadi media
  const headAscii = buffer.subarray(0, 64).toString('utf8').trim().toLowerCase()
  if (
    ct.startsWith('text/html') ||
    ct.startsWith('application/json') ||
    headAscii.startsWith('<!doctype html') ||
    headAscii.startsWith('<html') ||
    (headAscii.startsWith('{') && !detected)
  ) {
    return { kind: 'invalid', mime: ct || 'text/html', ext: 'html' }
  }

  if (mime.startsWith('image/')) {
    return { kind: 'image', mime, ext }
  }

  // Hati-hati: audio MP4/M4A sering dideteksi `video/mp4` jika hanya melihat container ISO BMFF,
  // maka cek HTTP Content-Type audio/* atau URL audio TikTok terlebih dahulu.
  if (ct.startsWith('audio/') || mime.startsWith('audio/') || (isAudioUrl(sourceUrl) && !ct.startsWith('video/'))) {
    return { kind: 'audio', mime: ct.startsWith('audio/') ? ct : (mime || 'audio/mpeg'), ext: ext || 'mp3' }
  }

  if (mime.startsWith('video/') || ct.startsWith('video/')) {
    return { kind: 'video', mime: mime || ct || 'video/mp4', ext: ext || 'mp4' }
  }

  return { kind: 'unknown', mime: mime || ct || 'application/octet-stream', ext }
}

/**
 * Download URL dan validasi tipe aslinya; otomatis konversi WebP/AVIF/HEIC ke JPEG agar mulus di WhatsApp
 */
async function downloadMediaWithType(url, referer = '') {
  const resp = await axios.get(url, {
    responseType: 'arraybuffer',
    timeout: 60000,
    maxContentLength: 100 * 1024 * 1024,
    headers: {
      'User-Agent': DEFAULT_UA,
      'Referer': referer || 'https://www.tiktok.com/',
      'Accept': '*/*',
      'Accept-Encoding': 'gzip, deflate, br',
      'Connection': 'keep-alive'
    }
  })

  let buffer = Buffer.from(resp.data)
  const contentType = resp.headers?.['content-type'] || ''
  const info = await detectBufferMediaType(buffer, contentType, url)

  if (info.kind === 'invalid') {
    throw new Error(`Server mengembalikan respons non-media (${info.mime})`)
  }

  if (info.kind === 'image' && /webp|avif|heic|heif/i.test(info.mime)) {
    try {
      buffer = await sharp(buffer).jpeg({ quality: 92 }).toBuffer()
      info.mime = 'image/jpeg'
      info.ext = 'jpg'
    } catch (convErr) {
      console.warn('[TikTok Image Convert Warning]:', convErr?.message || convErr)
    }
  }

  return { buffer, ...info }
}

// ─── UTIL: Expand URL pendek (vt.tiktok.com → www.tiktok.com/...) ──────────
async function expandUrl(url) {
  if (/tiktok\.com\/@[^/]+\/(?:video|photo)\/\d+/i.test(url)) return url
  try {
    const resp = await axios.get(url, {
      maxRedirects: 10,
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      validateStatus: () => true
    })
    return resp.request?.res?.responseUrl || resp.config?.url || url
  } catch {
    try {
      let current = url
      for (let i = 0; i < 5; i++) {
        const r = await axios.head(current, {
          maxRedirects: 0,
          timeout: 8000,
          validateStatus: () => true,
          headers: { 'User-Agent': DEFAULT_UA }
        })
        if (r.status >= 300 && r.status < 400 && r.headers?.location) {
          current = r.headers.location
        } else break
      }
      return current
    } catch {
      return url
    }
  }
}

function cleanTikTokUrl(url = '') {
  const trimmed = String(url || '').trim()
  if (/tiktok\.com\/@[^/]+\/(?:video|photo)\/\d+/i.test(trimmed)) {
    return trimmed.split('?')[0]
  }
  return trimmed
}

// ─── PARSER: tikvideo.app HTML (Video, Photo Slide, & Live Photo) ───────────
export function parseTikVideoHtml(html = '') {
  if (!html || typeof html !== 'string') return null
  const $ = cheerio.load(html)
  const title = $('h3').first().text().trim() || 'TikTok Media'

  let music = null
  const items = []

  // 1. Cek daftar slide / foto / live photo di dalam .download-box
  $('ul.download-box li').each((_, li) => {
    const $li = $(li)
    const thumbSrc = $li.find('.download-items__thumb img').attr('src') || null
    let slideImageUrl = null
    let slideVideoUrl = null

    $li.find('a[href^="http"]').each((__, a) => {
      const href = $(a).attr('href')
      if (!href) return
      const label = ($(a).text() + ' ' + ($(a).attr('title') || '')).toLowerCase()
      const decoded = decodeSnapCdnToken(href)
      const fname = (decoded?.filename || '').toLowerCase()
      const realUrl = decoded?.url || href

      if (/mp3|audio/.test(label) || fname.endsWith('.mp3') || isAudioUrl(realUrl)) {
        if (!music) music = href
        return
      }

      if (
        /live\s*photo|download\s*video|mp4/.test(label) ||
        fname.endsWith('.mp4') ||
        isVideoUrl(realUrl)
      ) {
        if (!slideVideoUrl) slideVideoUrl = href
      } else if (
        /download\s*image|photo|slide|gambar/.test(label) ||
        /\.(jpe?g|png|webp)$/.test(fname) ||
        isImageUrl(realUrl)
      ) {
        if (!slideImageUrl) slideImageUrl = href
      }
    })

    if (slideVideoUrl) {
      items.push({
        type: 'video',
        isLivePhoto: true,
        url: slideVideoUrl,
        videoUrl: slideVideoUrl,
        imageUrl: slideImageUrl || thumbSrc
      })
    } else if (slideImageUrl) {
      items.push({
        type: 'image',
        isLivePhoto: false,
        url: slideImageUrl,
        imageUrl: slideImageUrl,
        videoUrl: null
      })
    }
  })

  // 2. Cek tombol aksi utama di .dl-action (Video MP4 HD / MP4 / MP3; abaikan #ConvertToVideo)
  let hdPlay = null
  let sdPlay = null
  const convertAudio = $('#ConvertToVideo').attr('data-audioUrl') || $('#ConvertToVideo').attr('data-audiourl')
  if (convertAudio && /^https?:\/\//i.test(convertAudio)) {
    music = convertAudio
  }

  $('.dl-action a[href^="http"]').each((_, a) => {
    const href = $(a).attr('href')
    if (!href) return
    const label = ($(a).text() + ' ' + ($(a).attr('title') || '')).toLowerCase()
    const decoded = decodeSnapCdnToken(href)
    const fname = (decoded?.filename || '').toLowerCase()
    const realUrl = decoded?.url || href

    if (/mp3|audio/.test(label) || fname.endsWith('.mp3') || isAudioUrl(realUrl)) {
      if (!music) music = href
      return
    }

    if (/mp4\s*hd|\bhd\b/.test(label)) {
      if (!hdPlay) hdPlay = href
    } else if (/mp4|video|download/.test(label) || fname.endsWith('.mp4') || isVideoUrl(realUrl)) {
      if (!sdPlay) sdPlay = href
    }
  })

  // Jika sudah ada items (slide foto / live photo), jangan pakai play sebagai video utama
  const isSlidePost = items.length > 0
  const play = isSlidePost ? null : (hdPlay || sdPlay || null)
  const staticImages = isSlidePost
    ? items.map(i => i.imageUrl || i.url).filter(Boolean)
    : null

  if (!play && !isSlidePost) return null

  const { mediaType, items: finalItems } = classifyTikTokMedia({ play, items: isSlidePost ? items : null })
  return {
    provider: 'tikvideo',
    mediaType,
    title,
    play,
    playUrl: play,
    music,
    images: staticImages && staticImages.length > 0 ? staticImages : null,
    items: finalItems,
    duration: isSlidePost ? 0 : 1,
    needBuffer: true,
    referer: 'https://tikvideo.app/'
  }
}

// ─── API 1: tikwm.com via POST form-data ─────────────────────────────────────
async function getTikTokViaWM(url) {
  const { data } = await axios.post(
    'https://www.tikwm.com/api/',
    new URLSearchParams({ url, hd: '1' }),
    {
      timeout: 15000,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DEFAULT_UA,
        'Referer': 'https://www.tikwm.com/',
        'Accept': 'application/json'
      }
    }
  )
  if (!data || data.code !== 0 || !data.data) {
    throw new Error(`tikwm: ${data?.msg || 'unknown error'}`)
  }
  const d = data.data
  const music = d.music || d.music_info?.play || null

  // Ekstrak slide foto / live photo bila tersedia
  const rawImages = Array.isArray(d.images) && d.images.length > 0
    ? d.images
    : (Array.isArray(d.image_post_info?.images) && d.image_post_info.images.length > 0
        ? d.image_post_info.images
        : null)

  let items = null
  let images = null
  if (rawImages) {
    items = []
    images = []
    for (const entry of rawImages) {
      if (typeof entry === 'string') {
        const isVid = isVideoUrl(entry)
        items.push({
          type: isVid ? 'video' : 'image',
          isLivePhoto: isVid,
          url: entry,
          imageUrl: isVid ? null : entry,
          videoUrl: isVid ? entry : null
        })
        if (!isVid) images.push(entry)
      } else if (entry && typeof entry === 'object') {
        const imgUrl = entry.image_url || entry.url || entry.display_image?.url_list?.[0] || null
        const liveVid = entry.live_photo?.video_url || entry.live_photo_url || entry.video_url || entry.video?.play_addr?.url_list?.[0] || null
        if (liveVid) {
          items.push({
            type: 'video',
            isLivePhoto: true,
            url: liveVid,
            videoUrl: liveVid,
            imageUrl: imgUrl
          })
          if (imgUrl) images.push(imgUrl)
        } else if (imgUrl) {
          items.push({
            type: 'image',
            isLivePhoto: false,
            url: imgUrl,
            imageUrl: imgUrl,
            videoUrl: null
          })
          images.push(imgUrl)
        }
      }
    }
    if (items.length === 0) items = null
    if (images.length === 0) images = null
  }

  // Cek apakah candidate play benar-benar video (BUKAN track audio MP3 pada postingan foto!)
  const candidatePlay = d.hdplay || d.play || null
  const playIsActuallyAudio = Boolean(
    candidatePlay && (
      candidatePlay === music ||
      isAudioUrl(candidatePlay) ||
      (items && Number(d.duration || 0) === 0 && Number(d.size || 0) === 0)
    )
  )

  const play = playIsActuallyAudio ? null : candidatePlay

  // Jika TikWM mengembalikan 1 foto + video berdurasi pendek (Live Photo), jadikan live_photo item
  if (items && play && Number(d.duration || 0) > 0 && !playIsActuallyAudio && items.length === 1 && !items[0].videoUrl) {
    items[0] = {
      type: 'video',
      isLivePhoto: true,
      url: play,
      videoUrl: play,
      imageUrl: items[0].imageUrl
    }
  }

  const finalPlay = items ? null : play
  const { mediaType, items: finalItems } = classifyTikTokMedia({ play: finalPlay, items, images })

  if (!finalPlay && !finalItems) {
    throw new Error('tikwm: tidak menemukan video atau foto valid')
  }

  return {
    provider: 'tikwm',
    mediaType,
    title: d.title || 'TikTok Media',
    play: finalPlay,
    playUrl: finalPlay,
    music,
    images,
    items: finalItems,
    duration: Number(d.duration || 0),
    needBuffer: false,
    referer: 'https://www.tiktok.com/'
  }
}

// ─── API 2: TikVideo (SnapCDN — akurat untuk Video, Slide Foto, & Live Photo) ──
async function getTikTokViaTikVideo(url) {
  const { data } = await axios.post(
    'https://tikvideo.app/api/ajaxSearch',
    new URLSearchParams({ q: url, lang: 'en' }),
    {
      timeout: 15000,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': DEFAULT_UA,
        'Referer': 'https://tikvideo.app/',
        'Origin': 'https://tikvideo.app',
        'X-Requested-With': 'XMLHttpRequest'
      }
    }
  )

  if (!data || data.status !== 'ok' || typeof data.data !== 'string') {
    throw new Error(`tikvideo: ${data?.mess || 'respons tidak valid'}`)
  }

  const parsed = parseTikVideoHtml(data.data)
  if (!parsed) throw new Error('tikvideo: media tidak ditemukan di HTML')
  return parsed
}

// ─── PARSER: SSSTik HTML (Video, Slide Foto via slides_data, & MP3) ──────────
export function parseSSSTikHtml(html = '') {
  if (!html || typeof html !== 'string') return null

  const $ = cheerio.load(html)
  const title = (
    $('p.maintext').first().text() ||
    $('.ssr-caption').first().text() ||
    $('h2').first().text() ||
    ''
  ).trim() || 'TikTok Media'

  // 1. Ekstrak link audio MP3 (/ssstik/m/ atau teks Unduh MP3)
  let music = null
  $('a[href^="http"]').each((_, a) => {
    const href = $(a).attr('href') || ''
    const txt = $(a).text().toLowerCase()
    if (!music && (href.includes('/ssstik/m/') || /\bmp3\b|audio|music/.test(txt))) {
      music = href
    }
  })

  // 2. Cek slide foto dari input hidden `slides_data` (base64 JSON)
  const items = []
  const slidesRaw = $('input[name="slides_data"]').attr('value')
  if (slidesRaw) {
    try {
      const decoded = JSON.parse(Buffer.from(slidesRaw, 'base64').toString('utf8'))
      if (!music && typeof decoded.music === 'string' && /^https?:\/\//i.test(decoded.music)) {
        music = decoded.music
      }
      const numericKeys = Object.keys(decoded)
        .filter(k => /^\d+$/.test(k))
        .sort((a, b) => Number(a) - Number(b))

      for (const idx of numericKeys) {
        const slide = decoded[idx]
        const slideUrl = typeof slide === 'string' ? slide : (slide?.url || null)
        const slideVideo = typeof slide === 'object' ? (slide?.video || slide?.video_url || slide?.live_photo || null) : null
        if (slideVideo && /^https?:\/\//i.test(slideVideo)) {
          items.push({ type: 'video', isLivePhoto: true, url: slideVideo, videoUrl: slideVideo, imageUrl: slideUrl })
        } else if (slideUrl && /^https?:\/\//i.test(slideUrl)) {
          const isVid = isVideoUrl(slideUrl)
          items.push({
            type: isVid ? 'video' : 'image',
            isLivePhoto: isVid,
            url: slideUrl,
            imageUrl: isVid ? null : slideUrl,
            videoUrl: isVid ? slideUrl : null
          })
        }
      }
    } catch {
      // fallback ke anchor parsing di bawah
    }
  }

  // 3. Fallback parsing tombol slide `<a ...>Download this slide</a>`
  if (items.length === 0) {
    $('a[href^="http"]').each((_, a) => {
      const href = $(a).attr('href') || ''
      const txt = $(a).text().toLowerCase()
      if (href.includes('ssstik.io') || href.includes('/ssstik/m/')) return
      if (/download this slide|unduh slide|slide/.test(txt)) {
        const isVid = isVideoUrl(href)
        items.push({
          type: isVid ? 'video' : 'image',
          isLivePhoto: isVid,
          url: href,
          imageUrl: isVid ? null : href,
          videoUrl: isVid ? href : null
        })
      }
    })
  }

  if (items.length > 0) {
    const images = items.map(i => i.imageUrl || i.url).filter(Boolean)
    const { mediaType, items: finalItems } = classifyTikTokMedia({ items })
    return {
      provider: 'ssstik',
      mediaType,
      title,
      play: null,
      playUrl: null,
      music,
      images: images.length > 0 ? images : null,
      items: finalItems,
      duration: 0,
      needBuffer: true,
      referer: 'https://ssstik.io/'
    }
  }

  // 4. Bukan slide → cari link video no-watermark (ABAIKAN /ssstik/m/ dan link non-video!)
  let play = null
  $('a[href^="http"]').each((_, a) => {
    if (play) return
    const href = $(a).attr('href') || ''
    const txt = $(a).text().toLowerCase()
    if (
      href.includes('ssstik.io') ||
      href.includes('play.google.com') ||
      href.includes('/ssstik/m/') ||
      /\bmp3\b|audio/.test(txt)
    ) return

    if (/tanpa tanda air|without watermark|no watermark|\bhd\b|download/.test(txt) || href.includes('tikcdn.io/ssstik/')) {
      play = href
    }
  })

  if (!play) return null

  const { mediaType, items: finalItems } = classifyTikTokMedia({ play })
  return {
    provider: 'ssstik',
    mediaType,
    title,
    play: mediaType === 'video' ? play : null,
    playUrl: mediaType === 'video' ? play : null,
    music,
    images: mediaType !== 'video' && finalItems ? finalItems.map(i => i.url) : null,
    items: finalItems,
    duration: mediaType === 'video' ? 1 : 0,
    needBuffer: true,
    referer: 'https://ssstik.io/'
  }
}

async function getSSSTikToken(forceRefresh = false) {
  const now = Date.now()
  if (!forceRefresh && _ssstikTokenCache.token && now - _ssstikTokenCache.fetchedAt < 10 * 60 * 1000) {
    return _ssstikTokenCache.token
  }
  try {
    const { data } = await axios.get('https://ssstik.io/id', {
      timeout: 10000,
      headers: { 'User-Agent': DEFAULT_UA }
    })
    const match = String(data).match(/s_tt\s*=\s*['"]([^'"]+)['"]/)
    if (match?.[1]) {
      _ssstikTokenCache = { token: match[1], fetchedAt: now }
      return match[1]
    }
  } catch { /* fallback */ }
  return _ssstikTokenCache.token || 'NUd3U0Nr'
}

// ─── API 3: SSSTik ───────────────────────────────────────────────────────────
async function getTikTokViaSSST(url) {
  const fetchOnce = async (token) => {
    const { data } = await axios.post(
      'https://ssstik.io/abc?url=dl',
      new URLSearchParams({ id: url, locale: 'id', tt: token }),
      {
        timeout: 15000,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': DEFAULT_UA,
          'Referer': 'https://ssstik.io/id',
          'Origin': 'https://ssstik.io'
        }
      }
    )
    return data
  }

  let token = await getSSSTikToken(false)
  let html = await fetchOnce(token)
  if (!html || typeof html !== 'string' || html.length < 200) {
    token = await getSSSTikToken(true)
    html = await fetchOnce(token)
  }

  const parsed = parseSSSTikHtml(html)
  if (!parsed) throw new Error('ssstik: no link found in response')
  return parsed
}

// ─── API 4: Ryzumi API (Fallback bila IP ter-whitelist) ──────────────────────
async function getTikTokViaRyzumi(url) {
  const { data } = await axios.get(
    `https://api.ryzumi.net/api/downloader/tiktok?url=${encodeURIComponent(url)}`,
    {
      timeout: 10000,
      headers: { 'accept': 'application/json', 'User-Agent': DEFAULT_UA }
    }
  )

  if (!data) throw new Error('ryzumi: no response data')
  if (data.status === false || data.success === false || data.code === 400 || data.code === 500) {
    const errMsg = data.message || data.msg || data.error || data.err || 'request failed'
    throw new Error(`ryzumi: ${errMsg}`)
  }

  const candidates = [data.data?.result, data.result?.data, data.data, data.result, data].filter(Boolean)
  let title = null
  let play = null
  let music = null
  let items = null
  let images = null

  for (const d of candidates) {
    if (typeof d !== 'object') continue
    title = title || d.title || d.caption || d.desc || d.description || d.text

    if (!music) {
      for (const k of [d.music, d.audio, d.sound, d.music_info?.play, d.music_info?.url, d.audio_url, d.music_url]) {
        if (typeof k === 'string' && /^https?:\/\//i.test(k)) { music = k; break }
      }
    }

    // Prioritaskan deteksi images/slides/live_photo SEBELUM play!
    if (!items) {
      for (const list of [d.images, d.slides, d.photo, d.photos, d.slide, d.image_post_info?.images, Array.isArray(d.media) ? d.media : null]) {
        if (!Array.isArray(list) || list.length === 0) continue
        const parsedItems = []
        const parsedImgs = []
        for (const entry of list) {
          if (typeof entry === 'string' && /^https?:\/\//i.test(entry)) {
            const isVid = isVideoUrl(entry)
            parsedItems.push({ type: isVid ? 'video' : 'image', isLivePhoto: isVid, url: entry, imageUrl: isVid ? null : entry, videoUrl: isVid ? entry : null })
            if (!isVid) parsedImgs.push(entry)
          } else if (entry && typeof entry === 'object') {
            const imgUrl = entry.image_url || entry.url || entry.link || entry.src || entry.display_image?.url_list?.[0] || null
            const liveVid = entry.live_photo?.video_url || entry.video_url || (entry.type === 'video' ? entry.url : null)
            if (liveVid && /^https?:\/\//i.test(liveVid)) {
              parsedItems.push({ type: 'video', isLivePhoto: true, url: liveVid, videoUrl: liveVid, imageUrl: imgUrl })
              if (imgUrl) parsedImgs.push(imgUrl)
            } else if (imgUrl && /^https?:\/\//i.test(imgUrl)) {
              parsedItems.push({ type: 'image', isLivePhoto: false, url: imgUrl, imageUrl: imgUrl, videoUrl: null })
              parsedImgs.push(imgUrl)
            }
          }
        }
        if (parsedItems.length > 0) {
          items = parsedItems
          images = parsedImgs.length > 0 ? parsedImgs : null
          break
        }
      }
    }

    if (!play) {
      for (const k of [d.hdplay, d.play, d.video, d.nowm, d.no_watermark, d.nowatermark, d.video_url, d.videoUrl, d.play_url, d.playUrl, d.video_hd]) {
        if (typeof k === 'string' && /^https?:\/\//i.test(k) && !isAudioUrl(k)) {
          play = k
          break
        }
      }
    }
  }

  const finalPlay = items ? null : (play && play !== music && !isAudioUrl(play) ? play : null)
  const { mediaType, items: finalItems } = classifyTikTokMedia({ play: finalPlay, items, images })

  if (!finalPlay && !finalItems) {
    throw new Error('ryzumi: no video or images found in response')
  }

  return {
    provider: 'ryzumi',
    mediaType,
    title: title || 'TikTok Media',
    play: finalPlay,
    playUrl: finalPlay,
    music: music || null,
    images,
    items: finalItems,
    duration: finalItems ? 0 : 1,
    needBuffer: false,
    referer: 'https://www.tiktok.com/'
  }
}

// ─── API 5: Tiklydown (Fallback) ─────────────────────────────────────────────
async function getTikTokViaTiklydown(url) {
  const { data } = await axios.get(
    `https://api.tiklydown.eu.org/api/download?url=${encodeURIComponent(url)}`,
    { timeout: 10000, headers: { 'User-Agent': DEFAULT_UA, 'Accept': 'application/json' } }
  )
  const images = Array.isArray(data?.images) && data.images.length > 0
    ? data.images.map(img => (typeof img === 'string' ? img : img?.url)).filter(Boolean)
    : null
  const rawPlay = data?.video?.noWatermark || data?.video?.watermark || null
  const play = images ? null : (rawPlay && !isAudioUrl(rawPlay) ? rawPlay : null)
  const { mediaType, items } = classifyTikTokMedia({ play, images })

  if (!play && !items) throw new Error('tiklydown: no media')
  return {
    provider: 'tiklydown',
    mediaType,
    title: data?.title || 'TikTok Media',
    play,
    playUrl: play,
    music: data?.music?.play_url || null,
    images,
    items,
    duration: items ? 0 : 1,
    needBuffer: false,
    referer: 'https://www.tiktok.com/'
  }
}

// ─── Wrapper utama: expand URL → deteksi /photo/ vs /video/ → Multi-Provider ─
async function getTikTok(inputUrl, options = {}) {
  let cleanInput = cleanTikTokUrl(inputUrl)
  let url = cleanInput

  if (/vm\.tiktok|vt\.tiktok|bit\.ly|tiktok\.com\/t\//i.test(cleanInput)) {
    try {
      url = cleanTikTokUrl(await expandUrl(cleanInput))
      console.log(`[TikTok] URL expanded: ${url}`)
    } catch {
      url = cleanInput
    }
  }

  const isPhotoHint = /\/photo\/\d+/i.test(url)

  const validateResult = (name, result) => {
    if (!result || (!result.play && !(Array.isArray(result.items) && result.items.length > 0))) {
      throw new Error(`${name}: respons kosong`)
    }
    if (options?.preferMusic && !result.music) {
      throw new Error(`${name}: tidak memiliki track music`)
    }
    return result
  }

  // Untuk URL /photo/, jalankan provider terbaik secara paralel agar bisa memilih hasil terbaik
  // (prioritaskan hasil yang mendeteksi Live Photo / slide gambar asli, BUKAN video MP4 palsu!)
  if (isPhotoHint && !options?.preferMusic) {
    const settled = await Promise.allSettled([
      getTikTokViaTikVideo(url).then(r => validateResult('tikvideo', r)),
      getTikTokViaWM(url).then(r => validateResult('tikwm', r)),
      getTikTokViaSSST(url).then(r => validateResult('ssstik', r))
    ])

    const successes = settled
      .filter(s => s.status === 'fulfilled')
      .map(s => s.value)

    if (successes.length > 0) {
      // Skor prioritas untuk post /photo/:
      // 1) Live Photo / Mixed Slide dengan daftar items lengkap
      // 2) Photo Slide dengan daftar items lengkap
      // 3) Hasil dengan music track
      const score = (r) => {
        let s = 0
        if (r.mediaType === 'live_photo' || r.mediaType === 'mixed_slide') s += 100
        else if (r.mediaType === 'photo' && r.items?.length) s += 50
        if (r.music) s += 10
        if (r.provider === 'tikwm') s += 5 // Direct CDN cepat
        return s
      }
      successes.sort((a, b) => score(b) - score(a))
      const best = successes[0]
      // Lengkapi music jika pemenang belum punya music tapi provider lain punya
      if (!best.music) {
        const withMusic = successes.find(r => r.music)
        if (withMusic) best.music = withMusic.music
      }
      console.log(`[TikTok] ✅ Berhasil (/photo/) via ${best.provider} [tipe=${best.mediaType}, items=${best.items?.length || 0}]`)
      return best
    }
  }

  // Jalur umum (/video/ atau fallback /photo/): balapan paralel Tier 1 (tercepat & akurat)
  const wrapProvider = async (name, fn) => {
    const result = validateResult(name, await fn())
    // Pada URL /photo/, tolak hasil yang cuma memberi video tanpa items jika masih ada provider lain
    if (isPhotoHint && result.mediaType === 'video') {
      throw new Error(`${name}: URL foto tetapi hasil hanya video`)
    }
    console.log(`[TikTok] ✅ Berhasil via ${name} [tipe=${result.mediaType}]`)
    return result
  }

  try {
    return await Promise.any([
      wrapProvider('tikwm', () => getTikTokViaWM(url)),
      wrapProvider('tikvideo', () => getTikTokViaTikVideo(url)),
      wrapProvider('ssstik', () => getTikTokViaSSST(url))
    ])
  } catch (aggErr) {
    const fallbacks = [
      { name: 'ryzumi', fn: () => getTikTokViaRyzumi(url) },
      { name: 'tiklydown', fn: () => getTikTokViaTiklydown(url) }
    ]
    if (url !== inputUrl) {
      fallbacks.push({ name: 'tikwm-original', fn: () => getTikTokViaWM(inputUrl) })
    }

    let lastMsg = aggErr?.errors?.map(e => e.message).join(' | ') || ''
    for (const api of fallbacks) {
      try {
        const r = validateResult(api.name, await api.fn())
        console.log(`[TikTok] ✅ Berhasil (fallback) via ${api.name} [tipe=${r.mediaType}]`)
        return r
      } catch (e) {
        lastMsg = e.message || String(e)
        console.log(`[TikTok] ❌ ${api.name}: ${lastMsg}`)
      }
    }

    throw new Error(
      `❌ Semua server download TikTok sedang bermasalah.\n` +
      `Coba lagi nanti atau gunakan URL langsung dari aplikasi TikTok.\n` +
      `*(Error: ${lastMsg})*`
    )
  }
}

// ─── Search TikTok ────────────────────────────────────────────────────────────
async function searchTikTok(query) {
  const buildPostUrl = (v) => {
    const typePath = Array.isArray(v.images) && v.images.length > 0 ? 'photo' : 'video'
    return `https://www.tiktok.com/@${v.author.unique_id}/${typePath}/${v.video_id}`
  }

  try {
    const { data } = await axios.post(
      'https://www.tikwm.com/api/feed/search',
      new URLSearchParams({ keywords: query, count: 1, cursor: 0, web: 1 }),
      {
        timeout: 15000,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': DEFAULT_UA,
          'Referer': 'https://www.tikwm.com/'
        }
      }
    )
    if (data?.code === 0 && data?.data?.videos?.length) {
      return buildPostUrl(data.data.videos[0])
    }
  } catch { /* lanjut */ }

  try {
    const { data } = await axios.get('https://www.tikwm.com/api/feed/search', {
      params: { keywords: query, count: 1 },
      timeout: 15000,
      headers: { 'User-Agent': DEFAULT_UA }
    })
    if (data?.code === 0 && data?.data?.videos?.length) {
      return buildPostUrl(data.data.videos[0])
    }
  } catch { /* lanjut */ }

  throw new Error('Pencarian TikTok tidak ditemukan. Coba kirim link langsung.')
}

// ─── UTIL: Kirim Audio Pendamping Secara Aman ────────────────────────────────
async function sendTikTokMusic(conn, m, musicUrl, referer = '') {
  if (!musicUrl) return
  try {
    const buf = await downloadBuffer(musicUrl, referer || 'https://www.tiktok.com/')
    if (buf && buf.length > 1024) {
      await conn.sendMessage(m.chat, {
        audio: buf,
        mimetype: 'audio/mpeg'
      }, { quoted: m })
      return
    }
  } catch { /* fallback ke URL langsung */ }

  try {
    await conn.sendMessage(m.chat, {
      audio: { url: musicUrl },
      mimetype: 'audio/mpeg'
    }, { quoted: m })
  } catch (e) {
    console.warn('[TikTok Music Send Warning]:', e?.message || e)
  }
}

// ─── HANDLER UTAMA ────────────────────────────────────────────────────────────
let handler = async (m, { conn, text, usedPrefix, command }) => {
  const input = (m.quoted ? m.quoted.text : text)?.trim()
  if (!input) {
    return m.reply(status.warning(`Masukkan tautan atau kata kunci TikTok!\n> Contoh:\n> › *${usedPrefix + command} https://vt.tiktok.com/...*\n> › *${usedPrefix + command} elaina edit amv*`))
  }

  await m.react('⏳')

  try {
    let url = input
    if (!/^https?:\/\//i.test(input)) {
      await m.reply(status.wait(`Mencari konten TikTok untuk *"${input}"*...`))
      url = await searchTikTok(input)
    }

    const res = await getTikTok(url)
    const referer = res.referer || 'https://www.tiktok.com/'

    // ── 1. Foto Tunggal / Slide Foto / Live Photo / Mixed Carousel ───
    const slideItems = Array.isArray(res.items) && res.items.length > 0
      ? res.items
      : (Array.isArray(res.images) && res.images.length > 0
          ? res.images.map(u => ({ type: 'image', isLivePhoto: false, url: u, imageUrl: u, videoUrl: null }))
          : null)

    if (slideItems && slideItems.length > 0) {
      const labelType = res.mediaType === 'live_photo'
        ? 'Live Photo'
        : res.mediaType === 'mixed_slide'
          ? 'Foto & Live Photo'
          : (slideItems.length === 1 ? 'Foto' : 'Slide Foto')

      if (slideItems.length > 1) {
        await m.reply(status.wait(`Ditemukan ${toSmallNum(slideItems.length)} item *${labelType}*, sedang mengunduh & menyiapkan album...`))
      }

      const downloadedMedia = (await Promise.all(
        slideItems.map(async (item, i) => {
          try {
            let media
            try {
              media = await downloadMediaWithType(item.url, referer)
            } catch (primaryErr) {
              // Jika klip video live photo gagal, fallback ke foto statisnya bila tersedia
              if (item.imageUrl && item.imageUrl !== item.url) {
                media = await downloadMediaWithType(item.imageUrl, referer)
              } else {
                throw primaryErr
              }
            }

            if (media.kind !== 'image' && media.kind !== 'video') {
              return null
            }

            const isLiveSlide = media.kind === 'video'
            const itemLabel = isLiveSlide ? 'Live Photo (Motion)' : 'Foto (JPG)'
            const headerTitle = isLiveSlide
              ? 'TIKTOK LIVE PHOTO'
              : (slideItems.length === 1 ? 'TIKTOK PHOTO' : 'TIKTOK SLIDE')

            const caption = `*──  ୨୧ ✧ ${headerTitle} ✧ ୨୧  ──*

*╭  〔 ✦ ᴅ ᴇ ᴛ ᴀ ɪ ʟ  ᴍ ᴇ ᴅ ɪ ᴀ 〕*
> ⟡ ᴊᴜᴅᴜʟ : *${res.title || '-'}*
> ◈ ᴛɪᴘᴇ  : *${itemLabel}*${slideItems.length > 1 ? `\n> ❖ ꜱʟɪᴅᴇ : *${toSmallNum(i + 1)} / ${toSmallNum(slideItems.length)}*` : ''}
*╰───────────────*`.trim()

            return isLiveSlide
              ? { kind: 'video', content: { video: media.buffer, caption, mimetype: 'video/mp4' } }
              : { kind: 'image', content: { image: media.buffer, caption } }
          } catch (err) {
            console.error(`[TikTok Slide Download Error ${i}]`, err?.message || err)
            return null
          }
        })
      )).filter(Boolean)

      if (!downloadedMedia.length) {
        return m.reply(status.error('Gagal mengunduh media foto/live photo TikTok.'))
      }

      // 1 item → kirim langsung sebagai foto/live photo biasa (BUKAN album 1 item!)
      if (downloadedMedia.length === 1) {
        await conn.sendMessage(m.chat, downloadedMedia[0].content, { quoted: m })
      } else {
        // 2+ item → kirim sebagai WhatsApp Native Album (mendukung campuran foto + live photo!)
        const expectedImageCount = downloadedMedia.filter(x => x.kind === 'image').length
        const expectedVideoCount = downloadedMedia.filter(x => x.kind === 'video').length
        let sentAlbum = false

        try {
          const opener = generateWAMessageFromContent(
            m.chat,
            {
              messageContextInfo: { messageSecret: crypto.randomBytes(32) },
              albumMessage: {
                expectedImageCount,
                expectedVideoCount
              }
            },
            {
              userJid: jidNormalizedUser(conn.user.id),
              quoted: m,
              upload: conn.waUploadToServer
            }
          )

          await conn.relayMessage(opener.key.remoteJid, opener.message, {
            messageId: opener.key.id
          })

          for (const entry of downloadedMedia) {
            const msg = await generateWAMessage(opener.key.remoteJid, entry.content, {
              upload: conn.waUploadToServer
            })

            msg.message.messageContextInfo = {
              messageSecret: crypto.randomBytes(32),
              messageAssociation: {
                associationType: 1,
                parentMessageKey: opener.key
              }
            }

            await conn.relayMessage(msg.key.remoteJid, msg.message, {
              messageId: msg.key.id
            })
          }
          sentAlbum = true
        } catch (albumErr) {
          console.error('[TikTok Album Error]', albumErr)
        }

        if (!sentAlbum) {
          for (const entry of downloadedMedia) {
            await conn.sendMessage(m.chat, entry.content, { quoted: m })
            await new Promise(r => setTimeout(r, 700))
          }
        }
      }

      if (res.music) {
        await sendTikTokMusic(conn, m, res.music, referer)
      }
      await m.react('✅')
      return
    }

    // ── 2. Video Post (dengan Verifikasi Tipe Biner Nyata!) ─────────
    if (res.play) {
      const media = await downloadMediaWithType(res.play, referer)

      if (media.kind === 'image') {
        const caption = `*──  ୨୧ ✧ TIKTOK PHOTO ✧ ୨୧  ──*

*╭  〔 ✦ ᴅ ᴇ ᴛ ᴀ ɪ ʟ  ᴍ ᴇ ᴅ ɪ ᴀ 〕*
> ⟡ ᴊᴜᴅᴜʟ : *${res.title || '-'}*
> ◈ ᴛɪᴘᴇ  : *Foto (JPG)*
*╰───────────────*`.trim()

        await conn.sendMessage(m.chat, { image: media.buffer, caption }, { quoted: m })
        if (res.music) await sendTikTokMusic(conn, m, res.music, referer)
        await m.react('✅')
        return
      }

      if (media.kind === 'audio') {
        await conn.sendMessage(m.chat, {
          audio: media.buffer,
          mimetype: 'audio/mpeg'
        }, { quoted: m })
        await m.react('✅')
        return
      }

      const caption = `*──  ୨୧ ✧ TIKTOK DOWNLOADER ✧ ୨୧  ──*

*╭  〔 ✦ ᴅ ᴇ ᴛ ᴀ ɪ ʟ  ᴠ ɪ ᴅ ᴇ ᴏ 〕*
> ⟡ ᴊᴜᴅᴜʟ : *${res.title || '-'}*
> ◈ ᴛɪᴘᴇ  : *Video MP4 (No Watermark)*
*╰───────────────*

> _Media berhasil diunduh_`.trim()

      await conn.sendMessage(m.chat, {
        video: media.buffer,
        caption,
        mimetype: 'video/mp4'
      }, { quoted: m })

      if (res.music && !res.needBuffer) {
        await sendTikTokMusic(conn, m, res.music, referer)
      }

      await m.react('✅')
      return
    }

    throw new Error('Tidak ada media video atau foto yang dapat diunduh dari tautan ini.')
  } catch (e) {
    await m.react('❌')
    console.error('[TikTok Handler]', e)
    m.reply(status.error(`Gagal memproses tautan TikTok:\n> ${e?.message || e}`))
  }
}

handler.help = ['tt <link/kata kunci>', 'tiktok <link>', 'ttsearch <kata kunci>']
handler.tags = ['downloader']
handler.command = /^(tt|tiktok|ttsearch)$/i
handler.limit = true
handler.register = true
handler.desc = 'Mengunduh video, foto, slide, atau live photo TikTok tanpa watermark beserta audio.'
handler.tutorial = [
  '.tt <link>',
  '.ttsearch <kata kunci>',
  'Kirim link video/foto/live photo TikTok dengan perintah .tt atau cari dengan .ttsearch'
]

export {
  getTikTok,
  downloadBuffer,
  downloadMediaWithType,
  expandUrl,
  getTikTokViaWM,
  getTikTokViaTikVideo,
  getTikTokViaSSST,
  getTikTokViaRyzumi,
  getTikTokViaTiklydown
}

export default handler

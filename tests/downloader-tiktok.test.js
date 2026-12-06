import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import {
  classifyTikTokMedia,
  detectBufferMediaType,
  isAudioUrl,
  isImageUrl,
  isVideoUrl,
  parseSSSTikHtml,
  parseTikVideoHtml
} from '../plugins/downloader/downloader-tiktok.js'

function makeSnapToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `https://dl.snapcdn.app/get?token=${header}.${body}.sig`
}

test('URL classifiers distinguish audio, image, and video URLs accurately', () => {
  assert.equal(isAudioUrl('https://v16-ies-music.tiktokcdn-us.com/abc/video/tos/?mime_type=audio_mpeg'), true)
  assert.equal(isAudioUrl('https://tikcdn.io/ssstik/m/abc123'), true)
  assert.equal(isAudioUrl('https://v16m.tiktokcdn-us.com/abc/video/tos/?mime_type=video_mp4'), false)

  assert.equal(isImageUrl('https://p16-common-sign.tiktokcdn-us.com/tos-alisg-i-photomode-sg/abc~tplv-photomode-image.jpeg'), true)
  assert.equal(isImageUrl('https://p19-common-sign.tiktokcdn-us.com/abc~tplv-photomode-2k-shrink-v1:1200:0:q70.webp'), true)
  assert.equal(isImageUrl('https://v16m.tiktokcdn-us.com/abc/video/tos/?mime_type=video_mp4'), false)

  assert.equal(isVideoUrl('https://v16m.tiktokcdn-us.com/abc/video/tos/?mime_type=video_mp4'), true)
  assert.equal(isVideoUrl('https://v16-ies-music.tiktokcdn-us.com/abc/video/tos/?mime_type=audio_mpeg'), false)
})

test('parseTikVideoHtml handles standard video, photo carousel, and mixed live-photo carousel', () => {
  // 1. Standard video
  const hdHref = makeSnapToken({ url: 'https://v16m.tiktokcdn-us.com/vid?mime_type=video_mp4', filename: 'TikVideo.App_1_hd.mp4' })
  const mp3Href = makeSnapToken({ url: 'https://v16-ies-music.tiktokcdn-us.com/aud?mime_type=audio_mpeg', filename: 'TikVideo.App_1.mp3' })
  const videoHtml = `
    <div class="video-data">
      <h3>Test Video Title</h3>
      <div class="dl-action">
        <a href="${hdHref}">Download MP4 HD</a>
        <a href="${mp3Href}">Download MP3</a>
      </div>
    </div>`
  const vRes = parseTikVideoHtml(videoHtml)
  assert.equal(vRes.mediaType, 'video')
  assert.equal(vRes.play, hdHref)
  assert.equal(vRes.music, mp3Href)
  assert.equal(vRes.items, null)

  // 2. Mixed photo + live photo carousel (ignores #ConvertToVideo button!)
  const img1Href = makeSnapToken({ url: 'https://p16.tiktokcdn.com/slide1.jpeg', filename: 'TikVideo.App_2_1.jpeg' })
  const live2Href = makeSnapToken({ url: 'https://v16m.tiktokcdn.com/slide2?mime_type=video_mp4', filename: 'TikVideo.App_2_2.mp4' })
  const mixedHtml = `
    <div class="video-data">
      <h3>Mixed Dump</h3>
      <div class="dl-action">
        <a href="#" id="ConvertToVideo" data-audioUrl="https://v16-ies-music.tiktokcdn-us.com/song.mp3">Render Video</a>
        <a href="${mp3Href}">Download MP3</a>
      </div>
      <ul class="download-box">
        <li>
          <div class="download-items">
            <div class="download-items__thumb"><img src="https://p16.tiktokcdn.com/slide1.jpeg"></div>
            <div class="download-items__btn"><a href="${img1Href}" title="Download Image">Download Image</a></div>
          </div>
        </li>
        <li>
          <div class="download-items">
            <div class="download-items__thumb"><img src="https://p16.tiktokcdn.com/slide2_cover.jpeg"></div>
            <div class="download-items__btn">
              <a href="${live2Href}" title="Download Live Photo">Download Video</a>
            </div>
          </div>
        </li>
      </ul>
    </div>`
  const mRes = parseTikVideoHtml(mixedHtml)
  assert.equal(mRes.mediaType, 'mixed_slide')
  assert.equal(mRes.play, null)
  assert.equal(mRes.items.length, 2)
  assert.equal(mRes.items[0].type, 'image')
  assert.equal(mRes.items[0].isLivePhoto, false)
  assert.equal(mRes.items[1].type, 'video')
  assert.equal(mRes.items[1].isLivePhoto, true)
  assert.equal(mRes.items[1].imageUrl, 'https://p16.tiktokcdn.com/slide2_cover.jpeg')
  assert.equal(mRes.music, 'https://v16-ies-music.tiktokcdn-us.com/song.mp3')
})

test('parseSSSTikHtml extracts slides_data photos and never puts MP3 into play', () => {
  const slidesPayload = Buffer.from(JSON.stringify({
    '0': { url: 'https://p16.tiktokcdn.com/tos-alisg-i-photomode-sg/1.webp', width: 1200, height: 1600 },
    '1': { url: 'https://p16.tiktokcdn.com/tos-alisg-i-photomode-sg/2.webp', width: 1200, height: 1600 },
    music: 'https://v16-ies-music.tiktokcdn-us.com/track.mp3',
    item_id: '7712811278380600596'
  })).toString('base64')

  const slideHtml = `
    <p class="maintext">My Slide Post</p>
    <input name="slides_data" value="${slidesPayload}" />
    <a href="https://tikcdn.io/ssstik/m/abc123">Unduh MP3</a>
    <a href="https://tikcdn.io/ssstik/img1">Download this slide</a>`

  const res = parseSSSTikHtml(slideHtml)
  assert.equal(res.mediaType, 'photo')
  assert.equal(res.play, null)
  assert.equal(res.items.length, 2)
  assert.equal(res.images.length, 2)
  assert.equal(res.music, 'https://tikcdn.io/ssstik/m/abc123')
})

test('detectBufferMediaType identifies real image, audio, video, and rejects HTML error pages', async () => {
  const jpgBuf = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 255, g: 0, b: 0 } } }).jpeg().toBuffer()
  const webpBuf = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 0, g: 255, b: 0 } } }).webp().toBuffer()

  const jpgInfo = await detectBufferMediaType(jpgBuf, 'application/octet-stream')
  assert.equal(jpgInfo.kind, 'image')
  assert.equal(jpgInfo.mime, 'image/jpeg')

  const webpInfo = await detectBufferMediaType(webpBuf, 'application/octet-stream')
  assert.equal(webpInfo.kind, 'image')
  assert.equal(webpInfo.mime, 'image/webp')

  // Minimal MP4 ftyp header (isom)
  const mp4Header = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32])
  const vidInfo = await detectBufferMediaType(mp4Header, 'video/mp4')
  assert.equal(vidInfo.kind, 'video')

  // Audio-only MP4 served with audio/mp4 header (TikWM photo post trap!)
  const audMp4Info = await detectBufferMediaType(mp4Header, 'audio/mp4', 'https://v16-ies-music.tiktokcdn-us.com/x?mime_type=audio_mp4')
  assert.equal(audMp4Info.kind, 'audio')

  // HTML error page
  const htmlInfo = await detectBufferMediaType(Buffer.from('<!DOCTYPE html><html><body>Just a moment</body></html>'), 'text/html')
  assert.equal(htmlInfo.kind, 'invalid')
})

test('classifyTikTokMedia handles pure live_photo slides properly', () => {
  const res = classifyTikTokMedia({
    items: [
      { type: 'video', isLivePhoto: true, url: 'https://v16.tiktokcdn.com/live1.mp4', videoUrl: 'https://v16.tiktokcdn.com/live1.mp4', imageUrl: 'https://p16.tiktokcdn.com/live1.jpg' }
    ]
  })
  assert.equal(res.mediaType, 'live_photo')
  assert.equal(res.items.length, 1)
})

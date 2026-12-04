/**
 * Video sources in the degraded build.
 *
 * A static deployment cannot run yt-dlp or FFmpeg, so a clip comes either from
 * the user's disk or from a direct video link the browser can fetch itself. The
 * tab reads the metadata, builds the filmstrip with canvas, and later renders
 * export crops from the same bytes. Nothing is uploaded anywhere.
 */
import type { Thumbnail, VideoInfo } from '../../types'
import { ApiError } from '../api'

export type LoadPhase = 'cache' | 'metadata' | 'thumbnails' | 'complete'

export type LoadProgressHandler = (
  progress: number,
  phase: LoadPhase,
  message: string,
) => void

export interface LocalVideoSession {
  video_id: string
  /** The picked file, or `null` when the clip came from a link. */
  file: File | null
  url: string
  /** Set for link-loaded clips; the export element must use the same mode. */
  crossOrigin?: 'anonymous'
  info: VideoInfo
}

const VIDEO_EXTENSIONS = /\.(mp4|m4v|webm|ogv|ogg|mov|mkv|avi)$/i
const THUMB_WIDTH = 320
const THUMB_QUALITY = 0.7

const sessions = new Map<string, LocalVideoSession>()

/* ------------------------------------------------------------------ identity */

function hashIdentity(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Stable per-file identity: renaming the file changes it, re-picking the same
 * file does not. Kept to characters the local backend also accepts as a video
 * id, so browser projects remain importable.
 */
export function videoIdFor(file: File): string {
  return `local-${hashIdentity(`${file.name}|${file.size}|${file.lastModified}`)}`
}

export function titleFromFilename(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Untitled video'
}

/** Validate a pasted link: only http(s) is fetchable from a page. */
export function normalizeVideoUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(String(raw ?? '').trim())
  } catch {
    throw new ApiError('That is not a valid link.', 'INVALID_URL', 422)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ApiError(
      'Only http(s) video links can be loaded in the browser build.',
      'INVALID_URL',
      422,
    )
  }
  return parsed.toString()
}

/** Stable identity for a link, so a saved project can reopen the same clip. */
export function videoIdForUrl(rawUrl: string): string {
  return `web-${hashIdentity(normalizeVideoUrl(rawUrl))}`
}

export function filenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const last = parsed.pathname.split('/').filter(Boolean).pop()
    return last ? decodeURIComponent(last).slice(0, 255) : `${parsed.hostname}.mp4`
  } catch {
    return 'video'
  }
}

export function getSession(videoId: string): LocalVideoSession | null {
  return sessions.get(videoId) ?? null
}

export function isLoaded(videoId: string): boolean {
  return sessions.has(videoId)
}

/** Drop every object URL; used when the tab is torn down. */
export function releaseSessions(): void {
  for (const session of sessions.values()) {
    if (session.url.startsWith('blob:')) URL.revokeObjectURL(session.url)
  }
  sessions.clear()
}

/* -------------------------------------------------------------- media plumbing */

export function createVideoElement(
  url: string,
  options: { crossOrigin?: 'anonymous' } = {},
): HTMLVideoElement {
  const element = document.createElement('video')
  // Must be set before `src` so the request itself is made in CORS mode.
  if (options.crossOrigin) element.crossOrigin = options.crossOrigin
  element.src = url
  element.preload = 'auto'
  element.muted = true
  element.playsInline = true
  element.autoplay = false
  // Attached off-screen: browsers throttle or fail to decode detached media.
  element.style.position = 'fixed'
  element.style.left = '-10000px'
  element.style.top = '0'
  element.style.width = '1px'
  element.style.height = '1px'
  element.style.opacity = '0'
  element.style.pointerEvents = 'none'
  element.setAttribute('aria-hidden', 'true')
  element.tabIndex = -1
  document.body.append(element)
  return element
}

export function releaseVideoElement(element: HTMLVideoElement): void {
  try {
    element.pause()
    element.removeAttribute('src')
    element.load()
  } catch {
    // Releasing is best-effort; the element is discarded either way.
  }
  element.remove()
}

export function waitForMetadata(element: HTMLVideoElement): Promise<void> {
  const ready = () =>
    element.readyState >= HTMLMediaElement.HAVE_METADATA &&
    Number.isFinite(element.duration) &&
    element.duration > 0
  if (ready()) return Promise.resolve()

  return new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (error?: ApiError) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      element.removeEventListener('loadedmetadata', onReady)
      element.removeEventListener('durationchange', onReady)
      element.removeEventListener('error', onError)
      if (error) reject(error)
      else resolve()
    }
    const onReady = () => {
      if (ready()) finish()
    }
    const onError = () =>
      finish(
        new ApiError(
          'The browser could not read this video. MP4 (H.264) and WebM play everywhere; MKV and AVI often do not.',
          'PLAYBACK_FAILED',
          422,
        ),
      )
    const timer = window.setTimeout(
      () =>
        finish(
          new ApiError(
            'The video took too long to load. Try a shorter clip or a smaller file.',
            'VIDEO_LOAD_TIMEOUT',
            408,
          ),
        ),
      25_000,
    )
    element.addEventListener('loadedmetadata', onReady)
    element.addEventListener('durationchange', onReady)
    element.addEventListener('error', onError)
  })
}

/**
 * Seek and wait until the browser has a frame for that position. A frame
 * callback is the strongest signal; the fallback covers browsers without it.
 */
export function seekTo(element: HTMLVideoElement, time: number): Promise<void> {
  const limit = Number.isFinite(element.duration) ? Math.max(0, element.duration - 0.001) : time
  const target = Math.max(0, Math.min(time, limit))
  if (Math.abs(element.currentTime - target) < 0.0005 && element.readyState >= 2) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      element.removeEventListener('seeked', finish)
      element.removeEventListener('error', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, 8000)
    element.addEventListener('seeked', finish)
    element.addEventListener('error', finish)
    try {
      element.currentTime = target
    } catch {
      finish()
    }
  })
}

/** Wait for the decoded frame to be presentable after a seek. */
export function waitForPresentedFrame(element: HTMLVideoElement): Promise<void> {
  if (typeof element.requestVideoFrameCallback !== 'function') {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()))
  }
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(finish, 400)
    try {
      element.requestVideoFrameCallback(() => finish())
    } catch {
      requestAnimationFrame(finish)
    }
  })
}

/* --------------------------------------------------------------------- frame rate */

const COMMON_FRAME_RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 100, 119.88, 120]

/**
 * Container metadata is not exposed to the DOM, so the rate is measured from
 * the first frames the compositor presents. Falls back to `null` when the
 * browser cannot report frames; the caller then assumes 30 and the user can
 * correct it in the workspace.
 */
async function detectFrameRate(
  element: HTMLVideoElement,
  duration: number,
): Promise<number | null> {
  if (typeof element.requestVideoFrameCallback !== 'function' || duration < 0.4) return null

  const samples: number[] = []
  const restoreMuted = element.muted
  element.muted = true
  element.playbackRate = 1
  try {
    await element.play()
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        window.clearTimeout(timer)
        resolve()
      }
      const timer = window.setTimeout(finish, 2500)
      let last = 0
      const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
        const mediaTime = metadata.mediaTime
        if (last > 0) {
          const delta = mediaTime - last
          if (delta > 0.0005 && delta < 1) samples.push(delta)
        }
        last = mediaTime
        if (samples.length >= 12) {
          finish()
          return
        }
        try {
          element.requestVideoFrameCallback(onFrame)
        } catch {
          finish()
        }
      }
      try {
        element.requestVideoFrameCallback(onFrame)
      } catch {
        finish()
      }
    })
  } catch {
    return null
  } finally {
    try {
      element.pause()
      element.muted = restoreMuted
    } catch {
      // Ignore teardown races; the measurement already happened.
    }
  }

  if (samples.length < 4) return null
  samples.sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)]
  const raw = 1 / median
  if (!Number.isFinite(raw) || raw < 1 || raw > 240) return null
  const snapped = COMMON_FRAME_RATES.find((fps) => Math.abs(raw - fps) / fps < 0.005)
  return Math.round((snapped ?? raw) * 1000) / 1000
}

/* -------------------------------------------------------------------- filmstrip */

export function thumbnailSampleTimes(duration: number): number[] {
  const count = Math.min(64, Math.max(16, Math.round(duration * 1.2)))
  const last = Math.max(0, duration - 0.05)
  const times: number[] = []
  for (let index = 0; index < count; index += 1) {
    const requested = ((index + 0.5) * duration) / count
    times.push(Math.min(last, Math.max(0, Number(requested.toFixed(6)))))
  }
  return times
}

async function buildThumbnails(
  element: HTMLVideoElement,
  duration: number,
  onProgress?: (fraction: number, label: string) => void,
): Promise<Thumbnail[]> {
  const times = thumbnailSampleTimes(duration)
  const width = THUMB_WIDTH
  const height = Math.max(
    2,
    Math.round((width * element.videoHeight) / Math.max(1, element.videoWidth)) || width,
  )
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return []

  const thumbnails: Thumbnail[] = []
  for (let index = 0; index < times.length; index += 1) {
    const time = times[index]
    await seekTo(element, time)
    await waitForPresentedFrame(element)
    try {
      context.drawImage(element, 0, 0, width, height)
    } catch {
      continue
    }
    thumbnails.push({
      index: thumbnails.length,
      time,
      url: canvas.toDataURL('image/jpeg', THUMB_QUALITY),
    })
    onProgress?.(
      ((index + 1) / times.length) * 100,
      `Building the filmstrip... ${index + 1}/${times.length}`,
    )
  }
  return thumbnails
}

/* ------------------------------------------------------------------- load a file */

function looksLikeVideo(file: File): boolean {
  if (file.type.startsWith('video/')) return true
  return VIDEO_EXTENSIONS.test(file.name)
}

interface ClipRead {
  duration: number
  width: number
  height: number
  fps: number
  thumbnails: Thumbnail[]
}

/** Metadata, frame rate and filmstrip for an element that already has a source. */
async function readClip(
  element: HTMLVideoElement,
  onProgress?: LoadProgressHandler,
): Promise<ClipRead> {
  await waitForMetadata(element)
  const duration = Number(element.duration)
  const width = element.videoWidth
  const height = element.videoHeight
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new ApiError(
      'The video duration could not be read. The source may be corrupt.',
      'BAD_VIDEO',
      422,
    )
  }
  if (!width || !height) {
    throw new ApiError(
      'This source has no video track the browser can decode.',
      'BAD_VIDEO',
      422,
    )
  }

  onProgress?.(20, 'metadata', 'Reading video metadata...')
  const fps = (await detectFrameRate(element, duration)) ?? 30

  onProgress?.(28, 'thumbnails', 'Building the filmstrip...')
  const thumbnails = await buildThumbnails(element, duration, (fraction, label) => {
    onProgress?.(28 + fraction * 0.68, 'thumbnails', label)
  })

  return { duration, width, height, fps, thumbnails }
}

/**
 * Read a picked file into a `VideoInfo` the rest of the app already understands.
 * Re-picking a file that is still loaded returns the cached session.
 */
export async function loadFile(
  file: File,
  onProgress?: LoadProgressHandler,
): Promise<VideoInfo> {
  if (!file.size) {
    throw new ApiError('That file is empty.', 'EMPTY_FILE', 422)
  }
  if (!looksLikeVideo(file)) {
    throw new ApiError(
      'Choose a video file (MP4, WebM, MOV, MKV, ...).',
      'UNSUPPORTED_FILE',
      422,
    )
  }

  const videoId = videoIdFor(file)
  const cached = sessions.get(videoId)
  if (cached) return cached.info

  onProgress?.(4, 'cache', 'Reading the video file...')
  const url = URL.createObjectURL(file)
  const element = createVideoElement(url)

  try {
    const clip = await readClip(element, onProgress)
    const info: VideoInfo = {
      source_url: `local-file:${file.name}`,
      video_id: videoId,
      filename: file.name,
      title: titleFromFilename(file.name),
      duration: Math.round(clip.duration * 1e6) / 1e6,
      width: clip.width,
      height: clip.height,
      fps: clip.fps,
      size: file.size,
      codec: file.type || '',
      available: true,
      stream_url: url,
      thumbnail_count: clip.thumbnails.length,
      thumbnails: clip.thumbnails,
    }
    sessions.set(videoId, { video_id: videoId, file, url, info })
    onProgress?.(100, 'complete', 'Preparing workspace...')
    return info
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  } finally {
    releaseVideoElement(element)
  }
}

/**
 * Read a direct video link. The clip is fetched in CORS mode on purpose: the
 * filmstrip and every export crop are canvas reads, and a host without CORS
 * would give a tainted canvas instead of a working app. Failing loudly here is
 * much clearer than failing at export time.
 *
 * YouTube and similar pages cannot work: they are not video files, and a static
 * page has no server to resolve them.
 */
export async function loadUrl(
  rawUrl: string,
  onProgress?: LoadProgressHandler,
): Promise<VideoInfo> {
  const url = normalizeVideoUrl(rawUrl)
  const videoId = videoIdForUrl(url)
  const cached = sessions.get(videoId)
  if (cached) return cached.info

  onProgress?.(4, 'cache', 'Connecting to the video...')
  const element = createVideoElement(url, { crossOrigin: 'anonymous' })

  try {
    const clip = await readClip(element, onProgress)
    const filename = filenameFromUrl(url)
    const info: VideoInfo = {
      source_url: url,
      video_id: videoId,
      filename,
      title: titleFromFilename(filename),
      duration: Math.round(clip.duration * 1e6) / 1e6,
      width: clip.width,
      height: clip.height,
      fps: clip.fps,
      size: 0,
      codec: '',
      available: true,
      stream_url: url,
      thumbnail_count: clip.thumbnails.length,
      thumbnails: clip.thumbnails,
    }
    sessions.set(videoId, {
      video_id: videoId,
      file: null,
      url,
      crossOrigin: 'anonymous',
      info,
    })
    onProgress?.(100, 'complete', 'Preparing workspace...')
    return info
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === 'PLAYBACK_FAILED' || error.code === 'VIDEO_LOAD_TIMEOUT')
    ) {
      throw new ApiError(
        'That link could not be read. The host must allow cross-origin requests (CORS) and serve a format this browser can play (MP4/H.264 or WebM). Download the file and open it instead if the host does not.',
        'VIDEO_URL_BLOCKED',
        422,
      )
    }
    throw error
  } finally {
    releaseVideoElement(element)
  }
}
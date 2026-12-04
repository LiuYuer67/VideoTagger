/**
 * Tagboard — a tiny local web app for bulk-tagging a folder of PNGs.
 *
 * Each image `foo.png` keeps its tags in a sibling `foo.txt` as a
 * comma-separated list, which is the format the rest of VideoTagger uses.
 *
 * No dependencies and no build step: `npm run tagboard` starts this file.
 */

import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { promises as fsp, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(here, 'public')
const HOST = process.env.TAGBOARD_HOST || '127.0.0.1'
const PORT = Number(process.env.TAGBOARD_PORT || 5183)

const IS_WINDOWS = process.platform === 'win32'
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const STATIC_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/styles.css': 'styles.css',
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
}

const MAX_BODY_BYTES = 8 * 1024 * 1024

/* Grid thumbnails are decoded at display size instead of full resolution. They
   are derived cache files, keyed by the source bytes' mtime and size, so a
   changed image simply misses the cache. FFmpeg is optional: without it the
   original PNG is served and the app still works. */

const THUMB_DIR = path.join(os.tmpdir(), 'tagboard-thumbs')
const THUMB_WIDTH = 384
const THUMB_EXT = '.jpg'
const THUMB_TIMEOUT_MS = 20_000
const thumbInFlight = new Map()
let ffmpegUnavailable = false

function ffmpegCommand() {
  const configured = process.env.VIDEOTAGGER_FFMPEG
  if (configured && existsSync(configured)) return configured
  return 'ffmpeg'
}

/** Resolve true only when FFmpeg wrote a usable file; stdio stays closed. */
function runFfmpeg(args) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(ffmpegCommand(), args, { stdio: 'ignore', windowsHide: true })
    } catch {
      ffmpegUnavailable = true
      resolve(false)
      return
    }
    const timer = setTimeout(() => {
      child.kill()
      resolve(false)
    }, THUMB_TIMEOUT_MS)
    child.on('error', () => {
      clearTimeout(timer)
      ffmpegUnavailable = true
      resolve(false)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve(code === 0)
    })
  })
}

async function thumbnailFor(source, stat) {
  if (ffmpegUnavailable) return null

  const key = createHash('sha1')
    .update(`${source}|${stat.mtimeMs}|${stat.size}|${THUMB_WIDTH}|${THUMB_EXT}`)
    .digest('hex')
  const target = path.join(THUMB_DIR, `${key}${THUMB_EXT}`)

  const ready = await statOrNull(target)
  if (ready && ready.size > 0) return target
  if (thumbInFlight.has(target)) return thumbInFlight.get(target)

  const work = (async () => {
    await fsp.mkdir(THUMB_DIR, { recursive: true })
    const temp = path.join(THUMB_DIR, `${key}.${randomUUID().slice(0, 8)}${THUMB_EXT}`)
    const ok = await runFfmpeg([
      '-v',
      'error',
      '-y',
      '-i',
      source,
      '-vf',
      `scale=${THUMB_WIDTH}:-2:flags=fast_bilinear`,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      temp,
    ])
    if (!ok) {
      await fsp.unlink(temp).catch(() => {})
      return null
    }
    await fsp.rename(temp, target).catch(() => fsp.unlink(temp).catch(() => {}))
    const written = await statOrNull(target)
    return written && written.size > 0 ? target : null
  })()

  thumbInFlight.set(target, work)
  try {
    return await work
  } finally {
    thumbInFlight.delete(target)
  }
}

/* ------------------------------------------------------------------ helpers */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message })
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new Error('Request body is too large')
    chunks.push(chunk)
  }
  if (!total) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('Request body is not valid JSON')
  }
}

/** Comma/newline separated text -> ordered, case-insensitively de-duplicated tags. */
function parseTags(text) {
  const tags = []
  const seen = new Set()
  for (const raw of text.replace(/^\uFEFF/, '').split(/[\n,]/)) {
    const tag = raw.trim()
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
  }
  return tags
}

/**
 * Keep the file's own shape: same separator style it already used, and only a
 * trailing newline when it had one before. Small edits stay small.
 */
function formatTags(tags, previousText) {
  if (tags.length === 0) return ''
  const previous = previousText ?? ''
  const separator = previous && !previous.includes(', ') && previous.includes(',') ? ',' : ', '
  const trailing = previous.endsWith('\n') ? '\n' : ''
  return tags.join(separator) + trailing
}

function baseName(fileName) {
  return fileName.replace(/\.[^.]+$/, '')
}

function naturalSort(a, b) {
  return collator.compare(a, b)
}

function isSafeBaseName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length < 240 &&
    !/[/\\:*?"<>|]/.test(name) &&
    !name.startsWith('.')
  )
}

/** Resolve `name` inside `dir`, refusing anything that escapes the folder. */
function resolveInside(dir, name) {
  const root = path.resolve(dir)
  const target = path.resolve(root, name)
  const relative = path.relative(root, target)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
  return target
}

async function statOrNull(target) {
  try {
    return await fsp.stat(target)
  } catch {
    return null
  }
}

/** Pixel dimensions from a PNG's IHDR chunk, or null when it is not readable. */
async function pngSize(file) {
  let handle
  try {
    handle = await fsp.open(file, 'r')
    const header = Buffer.alloc(24)
    const { bytesRead } = await handle.read(header, 0, 24, 0)
    if (bytesRead < 24) return null
    if (header.readUInt32BE(0) !== 0x89504e47) return null
    const width = header.readUInt32BE(16)
    const height = header.readUInt32BE(20)
    return width > 0 && height > 0 ? { width, height } : null
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/* -------------------------------------------------------------------- folder */

/** Read one folder: its PNGs, its TXT tag files, and every tag in use. */
async function readFolder(dir) {
  const stat = await statOrNull(dir)
  if (!stat || !stat.isDirectory()) {
    const error = new Error('That folder does not exist or is not readable')
    error.status = 404
    throw error
  }

  const dirents = await fsp.readdir(dir, { withFileTypes: true })
  const images = []
  const tagFiles = []

  for (const entry of dirents) {
    if (!entry.isFile()) continue
    if (/\.png$/i.test(entry.name)) images.push(entry.name)
    else if (/\.txt$/i.test(entry.name)) tagFiles.push(entry.name)
  }

  images.sort(naturalSort)
  tagFiles.sort(naturalSort)

  // Pixel size comes from the PNG header, so the grid can reserve the right
  // box for every image and show it at its original aspect ratio.
  const sized = await Promise.all(
    images.map(async (name) => {
      const size = await pngSize(path.join(dir, name))
      return { name, width: size?.width ?? 0, height: size?.height ?? 0 }
    }),
  )

  const tagsByBase = {}
  const counts = new Map()

  for (const file of tagFiles) {
    const base = baseName(file)
    let text = ''
    try {
      text = await fsp.readFile(path.join(dir, file), 'utf8')
    } catch {
      text = ''
    }
    const tags = parseTags(text)
    tagsByBase[base] = tags
    for (const tag of tags) {
      const key = tag.toLowerCase()
      const existing = counts.get(key)
      if (existing) existing.count += 1
      else counts.set(key, { name: tag, count: 1 })
    }
  }

  const tags = [...counts.values()].sort(
    (a, b) => b.count - a.count || naturalSort(a.name, b.name),
  )

  return {
    dir: path.resolve(dir),
    name: path.basename(path.resolve(dir)) || path.resolve(dir),
    parent: path.dirname(path.resolve(dir)),
    images: sized,
    tagFiles,
    tagsByBase,
    tags,
  }
}

/**
 * Write one tag file. A read-only attribute (common in folders copied out of an
 * archive) is cleared and the write retried once; anything else surfaces with
 * the path so the caller can act on it.
 */
async function writeTagFile(target, content) {
  try {
    await fsp.writeFile(target, content, 'utf8')
    return
  } catch (error) {
    const recoverable = error.code === 'EPERM' || error.code === 'EACCES'
    if (!recoverable) {
      error.message = `${error.code || 'Error'} writing ${target}: ${error.message}`
      throw error
    }
    await fsp.chmod(target, 0o666).catch(() => {})
    try {
      await fsp.writeFile(target, content, 'utf8')
    } catch (retry) {
      retry.message =
        `Cannot write ${target} (${retry.code || 'denied'}). ` +
        'The file may be read-only or locked by another program, or this server may be ' +
        'running inside a restricted process. Start it from your own terminal with ' +
        '`npm run tagboard`.'
      throw retry
    }
  }
}

/** Write one folder's pending tag edits. `files` is [{ base, tags }]. */
async function writeFolder(dir, files) {
  const stat = await statOrNull(dir)
  if (!stat || !stat.isDirectory()) {
    const error = new Error('That folder does not exist or is not readable')
    error.status = 404
    throw error
  }

  const written = []
  const errors = []

  for (const entry of files) {
    const base = entry?.base
    const tags = entry?.tags
    if (!isSafeBaseName(base) || !Array.isArray(tags)) {
      errors.push({ base: String(base ?? ''), message: 'Invalid file entry' })
      continue
    }
    const safeTags = []
    const seen = new Set()
    for (const tag of tags) {
      if (typeof tag !== 'string') continue
      const clean = tag.trim()
      if (!clean) continue
      const key = clean.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      safeTags.push(clean)
    }

    const target = resolveInside(dir, `${base}.txt`)
    if (!target) {
      errors.push({ base, message: 'Refusing to write outside the folder' })
      continue
    }

    try {
      const previous = await fsp.readFile(target, 'utf8').catch(() => '')
      await writeTagFile(target, formatTags(safeTags, previous))
      written.push(base)
    } catch (error) {
      errors.push({ base, message: error.message })
    }
  }

  return { written, errors }
}

/* -------------------------------------------------------------- folder picker */

function listDrives() {
  const drives = []
  if (IS_WINDOWS) {
    for (let code = 65; code <= 90; code += 1) {
      const letter = String.fromCharCode(code)
      const target = `${letter}:\\`
      if (existsSync(target)) drives.push({ label: `${letter}:`, path: target })
    }
  }
  return drives
}

async function listPlaces() {
  const places = []
  const home = os.homedir()
  const cwd = process.cwd()
  // The app is started from the VideoTagger checkout, so that is the folder a
  // caller most likely wants and the one the picker opens on.
  places.push({ label: 'Project', path: cwd })
  places.push({ label: 'Home', path: home })
  for (const [label, folder] of [
    ['Pictures', 'Pictures'],
    ['Desktop', 'Desktop'],
    ['Downloads', 'Downloads'],
  ]) {
    const target = path.join(home, folder)
    if (existsSync(target)) places.push({ label, path: target })
  }
  for (const drive of listDrives()) {
    if (!places.some((place) => place.path.toLowerCase() === drive.path.toLowerCase())) {
      places.push(drive)
    }
  }
  return places
}

/** Sub-folders for the built-in folder picker. */
async function listFolders(dir) {
  const target = dir && dir.trim() ? path.resolve(dir) : process.cwd()
  const stat = await statOrNull(target)
  if (!stat || !stat.isDirectory()) {
    const error = new Error('That folder does not exist or is not readable')
    error.status = 404
    throw error
  }

  const dirents = await fsp.readdir(target, { withFileTypes: true })
  const folders = []
  for (const entry of dirents) {
    if (!entry.isDirectory()) continue
    if (entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') continue
    folders.push({ name: entry.name, path: path.join(target, entry.name), hidden: entry.name.startsWith('.') })
  }
  folders.sort((a, b) => naturalSort(a.name, b.name))

  const parent = path.dirname(target)
  return {
    dir: target,
    parent: parent === target ? null : parent,
    folders,
    places: await listPlaces(),
  }
}

/* ------------------------------------------------------------------ http glue */

async function serveStatic(req, res, urlPath) {
  const relative = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '')
  const target = path.join(PUBLIC_DIR, relative)
  const inside = path.relative(PUBLIC_DIR, target)
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return false
  const stat = await statOrNull(target)
  if (!stat || !stat.isFile()) return false
  res.writeHead(200, {
    'content-type': MIME[path.extname(target)] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
  })
  createReadStream(target).pipe(res)
  return true
}

/** Send one image file with a validator, honouring If-None-Match. */
async function sendImageFile(req, res, target, cacheControl = 'no-cache') {
  const stat = await statOrNull(target)
  if (!stat || !stat.isFile()) return sendError(res, 404, 'Image not found')

  const etag = `"${stat.mtimeMs.toString(36)}-${stat.size.toString(36)}"`
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag })
    return res.end()
  }

  const extension = path.extname(target).toLowerCase()
  res.writeHead(200, {
    'content-type': MIME[extension] || 'application/octet-stream',
    'content-length': stat.size,
    etag,
    'cache-control': cacheControl,
  })
  createReadStream(target).pipe(res)
}

async function serveImage(req, res, url) {
  const dir = url.searchParams.get('dir')
  const name = url.searchParams.get('name')
  if (!dir || !name) return sendError(res, 400, 'dir and name are required')
  if (!/\.png$/i.test(name)) return sendError(res, 400, 'Only .png files can be served')

  const target = resolveInside(dir, name)
  if (!target) return sendError(res, 400, 'Refusing to read outside the folder')

  return sendImageFile(req, res, target)
}

/** Downscaled grid image; falls back to the original when FFmpeg is missing. */
async function serveThumbnail(req, res, url) {
  const dir = url.searchParams.get('dir')
  const name = url.searchParams.get('name')
  if (!dir || !name) return sendError(res, 400, 'dir and name are required')
  if (!/\.png$/i.test(name)) return sendError(res, 400, 'Only .png files can be served')

  const source = resolveInside(dir, name)
  if (!source) return sendError(res, 400, 'Refusing to read outside the folder')

  const stat = await statOrNull(source)
  if (!stat || !stat.isFile()) return sendError(res, 404, 'Image not found')

  const thumb = await thumbnailFor(source, stat).catch(() => null)
  return sendImageFile(req, res, thumb || source, thumb ? 'private, max-age=300' : 'no-cache')
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`)
  const route = url.pathname

  try {
    if (req.method === 'GET' && route === '/api/places') {
      return sendJson(res, 200, { places: await listPlaces() })
    }

    if (req.method === 'GET' && route === '/api/list') {
      return sendJson(res, 200, await listFolders(url.searchParams.get('dir') || ''))
    }

    if (req.method === 'GET' && route === '/api/folder') {
      const dir = url.searchParams.get('dir')
      if (!dir) return sendError(res, 400, 'dir is required')
      return sendJson(res, 200, await readFolder(dir))
    }

    if (req.method === 'GET' && route === '/api/image') {
      return await serveImage(req, res, url)
    }

    if (req.method === 'GET' && route === '/api/thumb') {
      return await serveThumbnail(req, res, url)
    }

    if (req.method === 'POST' && route === '/api/save') {
      const body = await readJsonBody(req)
      const dir = body?.dir
      const files = body?.files
      if (typeof dir !== 'string' || !dir) return sendError(res, 400, 'dir is required')
      if (!Array.isArray(files)) return sendError(res, 400, 'files must be an array')
      if (files.length > 20000) return sendError(res, 400, 'Too many files in one save')
      const result = await writeFolder(dir, files)
      return sendJson(res, 200, result)
    }

    if (req.method === 'GET') {
      if (await serveStatic(req, res, route)) return
    }

    return sendError(res, 404, 'Not found')
  } catch (error) {
    if (res.headersSent) return res.end()
    sendError(res, error.status || 500, error.message || 'Unexpected server error')
  }
})

server.listen(PORT, HOST, () => {
  console.log(`Tagboard running at http://${HOST}:${PORT}`)
  console.log('Pick a folder in the browser, then click images to toggle tags.')
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set TAGBOARD_PORT to choose another one.`)
    process.exit(1)
  }
  throw error
})
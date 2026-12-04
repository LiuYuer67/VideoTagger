/**
 * Serve the assembled `_site/` folder exactly like a static host does: no API,
 * no rewrites. Use it to check that the degraded builds behave without a
 * backend (`npm run build:pages` first).
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { promises as fsp } from 'node:fs'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const site = join(root, '_site')
const host = process.env.PAGES_HOST || '127.0.0.1'
const port = Number(process.env.PAGES_PORT || 4180)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
}

/** Resolve a URL path inside `_site`, refusing anything that escapes it. */
function resolveRequestPath(urlPath) {
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  const relative = normalize(decoded).replace(/^([/\\])+/, '')
  if (relative.startsWith('..') || relative.includes(`..${sep}`)) return null
  const target = resolve(site, relative || 'index.html')
  if (target !== site && !target.startsWith(site + sep)) return null
  return target
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`)
  let target = resolveRequestPath(url.pathname)
  if (!target) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Bad request')
    return
  }

  let stat = await fsp.stat(target).catch(() => null)
  if (stat?.isDirectory()) {
    target = join(target, 'index.html')
    stat = await fsp.stat(target).catch(() => null)
  }
  // A static host has no API: answer unknown URLs with a real 404 page, which
  // is what tells the apps to run in browser mode.
  if (!stat?.isFile()) {
    const body = `<!doctype html><meta charset="utf-8"><title>404</title><p>Not found: ${url.pathname}</p>`
    res.writeHead(404, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    })
    res.end(body)
    return
  }

  res.writeHead(200, {
    'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
  })
  createReadStream(target).pipe(res)
})

server.listen(port, host, () => {
  console.log(`Static site on http://${host}:${port}`)
  console.log(`  ${host}:${port}/           VideoTagger (browser-only)`)
  console.log(`  ${host}:${port}/tagboard/  Tagboard (browser-only)`)
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Set PAGES_PORT to choose another one.`)
    process.exit(1)
  }
  throw error
})
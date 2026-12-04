/**
 * Build the static, backend-less site that GitHub Pages serves.
 *
 * Output (`_site/`):
 *   /            VideoTagger — the degraded build (local video file, IndexedDB)
 *   /tagboard/   Tagboard    — browser folder access instead of a Node server
 *
 * The frontend is built with a relative `base`, so the same files work at
 * `https://user.github.io/<repo>/` and under a custom domain without changes.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const site = join(root, '_site')
const isWindows = process.platform === 'win32'
const npmCli = process.env.npm_execpath
const npm = npmCli ? process.execPath : isWindows ? 'npm.cmd' : 'npm'
const npmArgs = npmCli ? [npmCli] : []

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
      shell: isWindows && /\.cmd$/i.test(command),
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`))
    })
  })
}

async function main() {
  console.log('Building the VideoTagger frontend...')
  await run(npm, [...npmArgs, '--prefix', 'frontend', 'run', 'build'])

  const dist = join(root, 'frontend', 'dist')
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error('frontend/dist/index.html is missing; the build did not produce a page.')
  }

  console.log('Assembling _site/...')
  await rm(site, { recursive: true, force: true })
  await mkdir(site, { recursive: true })
  await cp(dist, site, { recursive: true })
  await cp(join(root, 'tagboard', 'public'), join(site, 'tagboard'), { recursive: true })

  console.log('')
  console.log('Static site ready in _site/')
  console.log('  /            VideoTagger (browser-only build)')
  console.log('  /tagboard/   Tagboard (browser-only build)')
  console.log('')
  console.log('Check it with: npm run preview:pages')
}

main().catch((error) => {
  console.error(`Build failed: ${error.message}`)
  process.exit(1)
})
/**
 * Tagboard — client.
 *
 * Two ways to reach the same folder of `*.png` images and `*.txt` tag files:
 *
 * - `server` (the normal local app): the Node process owns the filesystem; this
 *   file reads a listing, streams images and posts tag edits back.
 * - `static` (a plain GitHub Pages deployment): there is no server. The browser
 *   asks for the folder directly through the File System Access API and writes
 *   the tag files in place; browsers without that API fall back to a read-only
 *   folder picker whose changes download as a ZIP.
 *
 * Everything here is plain DOM code: no framework, no build step.
 */

const $ = (id) => document.getElementById(id)

const API = 'api'
const STORAGE_KEY = 'tagboard.lastFolder'
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const naturalSort = (a, b) => collator.compare(a, b)
const encoder = new TextEncoder()

const state = {
  mode: 'server', // 'server' | 'static'
  handle: null, // FileSystemDirectoryHandle when the browser can write
  canWrite: false,
  dir: null,
  name: '',
  parent: '',
  images: [],
  tagFiles: [],
  tagsByBase: {}, // base -> tags shown in the UI (edited in place)
  diskTags: {}, // base -> tags as last read from / written to disk
  tagText: {}, // base -> original tag file text, to keep its comma style
  imageUrls: new Map(), // file name -> object URL (static mode)
  extraTags: new Set(), // tags created in the UI that have no members yet
  currentTag: null,
  filter: '',
  cells: new Map(), // base -> <button class="cell">
  saving: false,
  browse: { dir: '', parent: null, folders: [], places: [] },
}

/* ----------------------------------------------------------------- utils */

const baseOf = (fileName) => fileName.replace(/\.[^.]+$/, '')

/** Order-independent identity of a tag list, for dirty detection. */
function signature(tags) {
  return [...tags]
    .map((tag) => tag.toLowerCase())
    .sort()
    .join('\u0001')
}

function hasTag(base, tag) {
  const tags = state.tagsByBase[base]
  if (!tags || !tag) return false
  const key = tag.toLowerCase()
  return tags.some((item) => item.toLowerCase() === key)
}

function tagCounts() {
  const counts = new Map()
  for (const tags of Object.values(state.tagsByBase)) {
    for (const tag of tags) {
      const key = tag.toLowerCase()
      const entry = counts.get(key)
      if (entry) entry.count += 1
      else counts.set(key, { name: tag, count: 1 })
    }
  }
  for (const tag of state.extraTags) {
    const key = tag.toLowerCase()
    if (!counts.has(key)) counts.set(key, { name: tag, count: 0 })
  }
  return [...counts.values()].sort(
    (a, b) => b.count - a.count || collator.compare(a.name, b.name),
  )
}

function dirtyBases() {
  const bases = new Set([...Object.keys(state.tagsByBase), ...Object.keys(state.diskTags)])
  const dirty = []
  for (const base of bases) {
    const live = signature(state.tagsByBase[base] ?? [])
    const disk = signature(state.diskTags[base] ?? [])
    if (live !== disk) dirty.push(base)
  }
  return dirty.sort(collator.compare)
}

function toast(message, kind = 'info') {
  const el = $('toast')
  el.textContent = message
  el.className = kind === 'error' ? 'toast error' : 'toast'
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(
    () => {
      el.hidden = true
    },
    kind === 'error' ? 6000 : 2400,
  )
}
let toastTimer = null

/** Comma/newline separated text -> ordered, case-insensitively de-duplicated tags. */
function parseTags(text) {
  const tags = []
  const seen = new Set()
  for (const raw of String(text || '').replace(/^\uFEFF/, '').split(/[\n,]/)) {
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

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

/* ------------------------------------------------------------------- zip */

/* STORE-only ZIP writer: the tag files are tiny text, so one download with no
   compression beats N separate downloads. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(data) {
  let crc = 0xffffffff
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function createZip(entries, modified = new Date()) {
  const time =
    (modified.getHours() << 11) |
    (modified.getMinutes() << 5) |
    Math.floor(modified.getSeconds() / 2)
  const date =
    (((modified.getFullYear() - 1980) & 0x7f) << 9) |
    ((modified.getMonth() + 1) << 5) |
    modified.getDate()

  const records = entries.map((entry) => ({
    name: encoder.encode(entry.name),
    data: entry.data,
    crc: crc32(entry.data),
  }))
  let localSize = 0
  let centralSize = 0
  for (const record of records) {
    localSize += 30 + record.name.length + record.data.length
    centralSize += 46 + record.name.length
  }
  const output = new Uint8Array(localSize + centralSize + 22)
  const view = new DataView(output.buffer)
  let offset = 0
  const localOffsets = []

  for (const record of records) {
    localOffsets.push(offset)
    view.setUint32(offset, 0x04034b50, true)
    offset += 4
    view.setUint16(offset, 20, true)
    offset += 2
    view.setUint16(offset, 0x0800, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint16(offset, time, true)
    offset += 2
    view.setUint16(offset, date, true)
    offset += 2
    view.setUint32(offset, record.crc, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint16(offset, record.name.length, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    output.set(record.name, offset)
    offset += record.name.length
    output.set(record.data, offset)
    offset += record.data.length
  }

  const centralStart = offset
  records.forEach((record, index) => {
    view.setUint32(offset, 0x02014b50, true)
    offset += 4
    view.setUint16(offset, 20, true)
    offset += 2
    view.setUint16(offset, 20, true)
    offset += 2
    view.setUint16(offset, 0x0800, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint16(offset, time, true)
    offset += 2
    view.setUint16(offset, date, true)
    offset += 2
    view.setUint32(offset, record.crc, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint32(offset, record.data.length, true)
    offset += 4
    view.setUint16(offset, record.name.length, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint16(offset, 0, true)
    offset += 2
    view.setUint32(offset, 0, true)
    offset += 4
    view.setUint32(offset, localOffsets[index], true)
    offset += 4
    output.set(record.name, offset)
    offset += record.name.length
  })
  const centralEnd = offset

  view.setUint32(offset, 0x06054b50, true)
  offset += 4
  view.setUint16(offset, 0, true)
  offset += 2
  view.setUint16(offset, 0, true)
  offset += 2
  view.setUint16(offset, records.length, true)
  offset += 2
  view.setUint16(offset, records.length, true)
  offset += 2
  view.setUint32(offset, centralEnd - centralStart, true)
  offset += 4
  view.setUint32(offset, centralStart, true)
  offset += 4
  view.setUint16(offset, 0, true)

  return output
}

/* --------------------------------------------------------------- api calls */

async function api(path, options) {
  const response = await fetch(path, options)
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}

/** Ask the local Node server whether it is there; a static host answers 404. */
async function detectMode() {
  try {
    const response = await fetch(`${API}/places`, { headers: { Accept: 'application/json' } })
    if (!response.ok) return 'static'
    const data = await response.json().catch(() => null)
    return data && Array.isArray(data.places) ? 'server' : 'static'
  } catch {
    return 'static'
  }
}

/* -------------------------------------------------------------- folder load */

/**
 * Accept both payload shapes: `{name,width,height}` and the older `"name"`.
 * A server started before dimensions were added then still works, just without
 * reserved boxes, instead of breaking the grid entirely.
 */
function normaliseImages(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((entry) =>
      typeof entry === 'string'
        ? { name: entry, width: 0, height: 0 }
        : {
            name: String(entry?.name ?? ''),
            width: Number(entry?.width) || 0,
            height: Number(entry?.height) || 0,
          },
    )
    .filter((image) => image.name)
}

function resetWorkspace() {
  disposeObjectUrls()
  state.tagsByBase = {}
  state.diskTags = {}
  state.tagText = {}
  state.extraTags = new Set()
  state.currentTag = null
  state.filter = ''
  state.cells = new Map()
  $('tagInput').value = ''
  $('picker').hidden = true
  $('workspace').hidden = false
}

function disposeObjectUrls() {
  for (const url of state.imageUrls.values()) URL.revokeObjectURL(url)
  state.imageUrls = new Map()
}

async function openFolder(dir, { remember = true } = {}) {
  const data = await api(`${API}/folder?dir=${encodeURIComponent(dir)}`)

  state.dir = data.dir
  state.name = data.name
  state.parent = data.parent || ''
  state.handle = null
  state.canWrite = false
  state.images = normaliseImages(data.images)
  state.tagFiles = data.tagFiles
  resetWorkspace()

  for (const [base, tags] of Object.entries(data.tagsByBase)) {
    state.tagsByBase[base] = [...tags]
    state.diskTags[base] = [...tags]
  }

  if (remember) {
    try {
      localStorage.setItem(STORAGE_KEY, state.dir)
    } catch {
      /* private mode, never mind */
    }
  }

  renderFolderChip()
  renderGrid()
  renderTags()
  sync()

  if (state.images.length === 0) {
    toast('No .png files here — pick a folder that holds images.', 'error')
  }
}

/* ------------------------------------------------------- static folder load */

/** Pixel size from a PNG's IHDR header — no decode, so the grid never reflows. */
async function pngSize(file) {
  try {
    const buffer = await file.slice(0, 24).arrayBuffer()
    if (buffer.byteLength < 24) return null
    const bytes = new Uint8Array(buffer)
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
      return null
    }
    const view = new DataView(buffer)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    return width > 0 && height > 0 ? { width, height } : null
  } catch {
    return null
  }
}

/** Shared tail of both static pickers: turn files into the workspace state. */
async function openBrowserFolder({ name, images, tagTexts, handle }) {
  images.sort((a, b) => naturalSort(a.name, b.name))

  const sized = await Promise.all(
    images.map(async (entry) => {
      const size = await pngSize(entry.file)
      return { name: entry.name, width: size?.width ?? 0, height: size?.height ?? 0 }
    }),
  )

  state.handle = handle || null
  state.canWrite = Boolean(handle)
  state.dir = name
  state.name = name
  state.parent = ''
  resetWorkspace()

  const urls = new Map()
  for (const entry of images) urls.set(entry.name, URL.createObjectURL(entry.file))
  state.imageUrls = urls
  state.images = sized
  state.tagFiles = [...tagTexts.keys()]
    .map((base) => `${base}.txt`)
    .sort((a, b) => naturalSort(a, b))

  for (const [base, text] of tagTexts) {
    const tags = parseTags(text)
    state.tagsByBase[base] = [...tags]
    state.diskTags[base] = [...tags]
    state.tagText[base] = text
  }

  renderFolderChip()
  renderGrid()
  renderTags()
  sync()

  if (state.images.length === 0) {
    toast('No .png files in that folder.', 'error')
  }
}

async function openDirectoryHandle(handle) {
  if (typeof handle.requestPermission !== 'function') {
    throw new Error('This browser cannot ask for folder write access.')
  }
  const permission = await handle.requestPermission({ mode: 'readwrite' })
  if (permission !== 'granted') {
    throw new Error('Folder access was not granted, so the tag files cannot be written.')
  }

  const images = []
  const tagTexts = new Map()
  for await (const [name, entry] of handle.entries()) {
    if (entry.kind !== 'file') continue
    if (/\.png$/i.test(name)) {
      images.push({ name, file: await entry.getFile() })
    } else if (/\.txt$/i.test(name)) {
      tagTexts.set(baseOf(name), await (await entry.getFile()).text())
    }
  }
  await openBrowserFolder({ name: handle.name, images, tagTexts, handle })
}

async function openDirectoryInput(fileList) {
  const files = [...fileList].filter((file) => file && file.name)
  if (!files.length) return
  const first = files.find((file) => file.webkitRelativePath)
  const root = first ? first.webkitRelativePath.split('/')[0] : 'folder'

  const images = []
  const tagTexts = new Map()
  for (const file of files) {
    // The directory input can include nested folders; this app only tags the
    // folder that was picked, exactly like the local server does.
    const depth = (file.webkitRelativePath || '').split('/').filter(Boolean).length
    if (depth > 2) continue
    if (/\.png$/i.test(file.name)) images.push({ name: file.name, file })
    else if (/\.txt$/i.test(file.name)) tagTexts.set(baseOf(file.name), await file.text())
  }
  await openBrowserFolder({ name: root, images, tagTexts, handle: null })
}

/** Static mode: native folder access first, read-only input as the fallback. */
async function pickFolder() {
  if (state.mode !== 'static') {
    await openPicker(state.dir || '')
    return
  }
  if (typeof window.showDirectoryPicker === 'function') {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'tagboard' })
      await openDirectoryHandle(handle)
      return
    } catch (error) {
      if (error && error.name === 'AbortError') return
      toast(error.message || 'That folder could not be opened', 'error')
      return
    }
  }
  $('directoryInput').click()
}

function renderFolderChip() {
  const button = $('folderButton')
  $('folderName').textContent = state.name
  $('folderPath').textContent =
    state.mode === 'static'
      ? state.canWrite
        ? 'Browser folder · writes go straight to disk'
        : 'Browser folder · Update downloads a ZIP'
      : state.dir
  button.title = state.mode === 'static'
    ? `${state.name}\n${state.images.length} image(s) · ${state.tagFiles.length} tag file(s)\nClick to choose another folder`
    : `${state.dir}\n${state.images.length} image(s) · ${state.tagFiles.length} tag file(s)\nClick to choose another folder`
}

/* --------------------------------------------------------------------- tags */

function renderTags() {
  const list = $('tagList')
  list.textContent = ''

  const filter = state.filter.trim().toLowerCase()
  let tags = tagCounts()

  if (filter) {
    tags = tags.filter((tag) => tag.name.toLowerCase().includes(filter))
    tags.sort((a, b) => {
      const aStarts = a.name.toLowerCase().startsWith(filter) ? 0 : 1
      const bStarts = b.name.toLowerCase().startsWith(filter) ? 0 : 1
      if (aStarts !== bStarts) return aStarts - bStarts
      return b.count - a.count || collator.compare(a.name, b.name)
    })
  }

  const exact = filter ? tags.find((tag) => tag.name.toLowerCase() === filter) : null
  const created = new Set([...state.extraTags].map((tag) => tag.toLowerCase()))

  for (const tag of tags) {
    const chip = makeChip(tag.name, tag.count)
    // A tag created in this session that nothing uses yet.
    if (created.has(tag.name.toLowerCase()) && tag.count === 0) {
      chip.classList.add('new')
      chip.title = `New tag "${tag.name}" — click images to apply it`
    }
    list.append(chip)
  }

  if (filter && !exact) {
    const create = makeChip(state.filter.trim(), 0)
    create.classList.add('new')
    create.title = `Create the tag "${state.filter.trim()}"`
    list.append(create)
  }

  if (!list.children.length) {
    const hint = document.createElement('span')
    hint.className = 'tag-list-empty'
    hint.textContent = state.tagFiles.length || Object.keys(state.tagsByBase).length
      ? 'No tag matches that filter'
      : 'No tags yet — type one to create it'
    list.append(hint)
  }

  const add = document.createElement('button')
  add.type = 'button'
  add.className = 'chip chip-add'
  add.textContent = '+'
  add.title = 'New tag — type a name, then Enter'
  add.setAttribute('aria-label', 'Create a new tag')
  add.addEventListener('click', () => openNewTag())
  list.append(add)

  revealActiveChip(list)
}

/** Keep the selected chip visible in the single scrolling row. */
function revealActiveChip(list) {
  const active = list.querySelector('.chip.on')
  if (!active) return
  const chip = active.getBoundingClientRect()
  const row = list.getBoundingClientRect()
  if (chip.left < row.left || chip.right > row.right) {
    list.scrollLeft += chip.left - row.left - (row.width - chip.width) / 2
  }
}

function focusTagInput() {
  const input = $('tagInput')
  if (document.activeElement !== input) input.focus({ preventScroll: true })
}

function openNewTag(prefill = '') {
  const form = $('newTagForm')
  form.hidden = false
  const input = $('newTagInput')
  input.value = prefill
  input.focus()
  input.select()
}

function closeNewTag() {
  const form = $('newTagForm')
  if (form) form.hidden = true
}

function makeChip(name, count) {
  const chip = document.createElement('button')
  chip.type = 'button'
  chip.className = 'chip'
  chip.dataset.tag = name
  chip.title = `${count} file(s) tagged "${name}"`
  if (state.currentTag && name.toLowerCase() === state.currentTag.toLowerCase()) {
    chip.classList.add('on')
    chip.setAttribute('aria-selected', 'true')
  }
  chip.setAttribute('role', 'option')

  const label = document.createElement('span')
  label.textContent = name
  chip.append(label)

  if (count > 0) {
    const badge = document.createElement('span')
    badge.className = 'count'
    badge.textContent = String(count)
    chip.append(badge)
  }

  chip.addEventListener('click', () => selectTag(name))
  return chip
}

function selectTag(name) {
  const clean = String(name || '').trim()
  if (!clean) return clearTag()
  // Clicking the active tag again turns it off.
  if (state.currentTag && clean.toLowerCase() === state.currentTag.toLowerCase()) {
    return clearTag()
  }

  const known = tagCounts().find((tag) => tag.name.toLowerCase() === clean.toLowerCase())
  state.currentTag = known ? known.name : clean
  if (!known) {
    state.extraTags.add(state.currentTag)
    toast(`New tag "${state.currentTag}" — click images to apply it`)
  }

  closeNewTag()
  state.filter = ''
  $('tagInput').value = ''
  renderTags()
  sync()
  focusTagInput()
}

function clearTag() {
  state.currentTag = null
  state.filter = ''
  $('tagInput').value = ''
  renderTags()
  sync()
}

/* --------------------------------------------------------------------- grid */

function renderGrid() {
  const grid = $('grid')
  grid.textContent = ''
  state.cells.clear()

  const empty = state.images.length === 0
  grid.hidden = empty
  $('gridEmpty').hidden = !empty

  const fragment = document.createDocumentFragment()
  for (const image of state.images) {
    const fileName = image.name
    const base = baseOf(fileName)
    const cell = document.createElement('button')
    cell.type = 'button'
    cell.className = 'cell'
    cell.dataset.base = base
    cell.dataset.file = fileName
    cell.title = fileName
    if (image.width > 0 && image.height > 0) {
      // Width follows the image's own shape at a shared row height.
      cell.style.setProperty('--ratio', String(image.width / image.height))
    }

    const img = document.createElement('img')
    img.alt = fileName
    img.loading = 'lazy'
    img.decoding = 'async'
    // Width/height attributes reserve the exact box before the bytes arrive,
    // so the grid never reflows and nothing is cropped.
    if (image.width > 0 && image.height > 0) {
      img.width = image.width
      img.height = image.height
    }
    img.src =
      state.imageUrls.get(fileName) ||
      `${API}/thumb?dir=${encodeURIComponent(state.dir)}&name=${encodeURIComponent(fileName)}`

    const hit = document.createElement('span')
    hit.className = 'hit'
    hit.textContent = '✓'
    hit.setAttribute('aria-hidden', 'true')

    cell.append(img, hit)
    fragment.append(cell)
    state.cells.set(base, cell)
  }
  grid.append(fragment)
}

/** Refresh the per-cell highlight/dirty state without rebuilding the grid. */
function syncCells() {
  const grid = $('grid')
  const tag = state.currentTag
  grid.classList.toggle('has-tag', Boolean(tag))

  const dirty = new Set(dirtyBases())

  for (const [base, cell] of state.cells) {
    const on = hasTag(base, tag)
    cell.classList.toggle('on', on)
    cell.classList.toggle('is-pending', dirty.has(base))
    const tags = state.tagsByBase[base] ?? []
    cell.title = tags.length ? `${cell.dataset.file} · ${tags.join(', ')}` : cell.dataset.file
  }
}

/* ------------------------------------------------------------------ actions */

function toggleImage(base) {
  if (!state.currentTag) {
    toast('Select a tag first, then click images.', 'hint')
    const input = $('tagInput')
    input.classList.remove('pulse')
    void input.offsetWidth
    input.classList.add('pulse')
    input.focus()
    return
  }

  const tags = [...(state.tagsByBase[base] ?? [])]
  const key = state.currentTag.toLowerCase()
  const index = tags.findIndex((tag) => tag.toLowerCase() === key)

  if (index >= 0) {
    tags.splice(index, 1)
  } else {
    tags.push(state.currentTag)
    state.extraTags.add(state.currentTag)
  }
  state.tagsByBase[base] = tags

  renderTags()
  sync()
  // Keep the keyboard on the tag box: click images, then type the next tag.
  focusTagInput()
}

async function saveChanges() {
  if (state.saving) return
  const bases = dirtyBases()
  if (!bases.length) return

  state.saving = true
  sync()

  try {
    if (state.mode === 'static') {
      await saveStatic(bases)
      return
    }

    const files = bases.map((base) => ({ base, tags: state.tagsByBase[base] ?? [] }))
    const result = await api(`${API}/save`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dir: state.dir, files }),
    })

    for (const base of result.written) {
      state.diskTags[base] = [...(state.tagsByBase[base] ?? [])]
    }

    if (result.errors?.length) {
      toast(
        `Saved ${result.written.length} file(s); ${result.errors.length} failed — ${result.errors[0].message}`,
        'error',
      )
    } else {
      toast(`Saved ${result.written.length} tag file${result.written.length === 1 ? '' : 's'}`)
    }
  } catch (error) {
    toast(error.message, 'error')
  } finally {
    state.saving = false
    sync()
  }
}

/** Static mode: write through the folder handle, or download a ZIP fallback. */
async function saveStatic(bases) {
  if (!state.handle) {
    const entries = []
    const nextText = new Map()
    for (const base of bases) {
      const text = formatTags(state.tagsByBase[base] ?? [], state.tagText[base] ?? '')
      nextText.set(base, text)
      entries.push({ name: `${base}.txt`, data: encoder.encode(text) })
    }
    const zip = createZip(entries)
    downloadBlob(new Blob([zip], { type: 'application/zip' }), `${state.name || 'tags'}-tags.zip`)

    for (const base of bases) {
      state.diskTags[base] = [...(state.tagsByBase[base] ?? [])]
      state.tagText[base] = nextText.get(base) ?? ''
    }
    toast(
      `Downloaded ${bases.length} tag file${bases.length === 1 ? '' : 's'} as a ZIP — move them into the folder`,
    )
    return
  }

  const written = []
  const errors = []

  for (const base of bases) {
    try {
      const handle = await state.handle.getFileHandle(`${base}.txt`, { create: true })
      const previous = await handle
        .getFile()
        .then((file) => file.text())
        .catch(() => state.tagText[base] ?? '')
      const text = formatTags(state.tagsByBase[base] ?? [], previous)
      const writable = await handle.createWritable()
      await writable.write(text)
      await writable.close()
      state.diskTags[base] = [...(state.tagsByBase[base] ?? [])]
      state.tagText[base] = text
      written.push(base)
    } catch (error) {
      errors.push({ base, message: error.message })
    }
  }

  if (errors.length) {
    toast(
      `Saved ${written.length} file(s); ${errors.length} failed — ${errors[0].message}`,
      'error',
    )
  } else {
    toast(`Saved ${written.length} tag file${written.length === 1 ? '' : 's'}`)
  }
}

function discardChanges() {
  for (const base of Object.keys(state.tagsByBase)) {
    if (state.diskTags[base]) state.tagsByBase[base] = [...state.diskTags[base]]
    else delete state.tagsByBase[base]
  }
  for (const base of Object.keys(state.diskTags)) {
    if (!(base in state.tagsByBase)) state.tagsByBase[base] = [...state.diskTags[base]]
  }
  state.extraTags = new Set()
  renderTags()
  sync()
  toast('Discarded unsaved changes')
}

/** Push state into the header controls. */
function sync() {
  const dirty = dirtyBases()
  const count = dirty.length

  $('updateButton').disabled = count === 0 || state.saving
  $('updateButton').textContent = state.saving
    ? 'Saving...'
    : count > 0
      ? `Update (${count})`
      : 'Update'

  $('discardButton').hidden = count === 0 || state.saving
  $('pendingLabel').hidden = count === 0
  $('pendingLabel').textContent = count > 0 ? `${count} unsaved` : ''
  $('clearTagButton').hidden = !state.currentTag
  $('tagInput').placeholder = state.currentTag ? `Filter tags (${state.currentTag})` : 'Filter or create a tag'

  syncCells()
}

/* ------------------------------------------------------------- folder picker */

async function openPicker(startDir = '') {
  $('picker').hidden = false
  $('pickerClose').hidden = !state.dir
  if (state.mode === 'static') {
    renderStaticPicker()
    return
  }
  await browse(startDir || state.dir || '')
  setTimeout(() => $('pathInput').focus(), 30)
}

function renderStaticPicker() {
  $('staticPicker').hidden = false
  const canWrite = typeof window.showDirectoryPicker === 'function'
  $('staticHint').textContent = canWrite
    ? 'The browser asks for the folder directly. Tag files are written in place; nothing is uploaded.'
    : 'This browser cannot write to a folder. Changed tag files download as a ZIP that you place in the folder yourself.'
  $('chooseFolderButton').textContent = canWrite ? 'Choose folder' : 'Choose folder (read-only)'
}

async function browse(dir) {
  const next = (dir && dir.trim()) || state.browse.dir || ''
  try {
    const data = await api(`${API}/list?dir=${encodeURIComponent(next)}`)
    state.browse = data
    $('pathInput').value = data.dir
    $('pathInput').placeholder = data.dir
    $('upButton').disabled = !data.parent
    $('pickerHint').textContent = data.folders.length
      ? `${data.folders.length} folder${data.folders.length === 1 ? '' : 's'} in ${data.dir}`
      : `No sub-folders in ${data.dir}`
    renderPlaces()
    renderCrumbs()
    renderFolderRows()
  } catch (error) {
    toast(error.message, 'error')
  }
}

function renderPlaces() {
  const container = $('places')
  container.textContent = ''
  for (const place of state.browse.places ?? []) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'place'
    button.textContent = place.label
    button.title = place.path
    if (place.path.toLowerCase() === state.browse.dir.toLowerCase()) button.classList.add('on')
    button.addEventListener('click', () => browse(place.path))
    container.append(button)
  }
}

function crumbsFor(full) {
  const separator = full.includes('\\') ? '\\' : '/'
  const absolutePosix = full.startsWith('/')
  const parts = full.split(/[\\/]+/).filter(Boolean)
  const crumbs = []
  let acc = absolutePosix ? '/' : ''
  for (const part of parts) {
    if (!acc) acc = part
    else if (acc.endsWith('\\') || acc.endsWith('/')) acc += part
    else acc += separator + part
    if (part.endsWith(':') && !acc.endsWith('\\') && !acc.endsWith('/')) acc += '\\'
    crumbs.push({ label: part, path: acc })
  }
  return crumbs
}

function renderCrumbs() {
  const container = $('crumbs')
  container.textContent = ''
  const crumbs = crumbsFor(state.browse.dir)
  crumbs.forEach((crumb, index) => {
    if (index > 0) {
      const sep = document.createElement('span')
      sep.className = 'crumb-sep'
      sep.textContent = '›'
      container.append(sep)
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'crumb'
    button.textContent = crumb.label
    button.title = crumb.path
    button.addEventListener('click', () => browse(crumb.path))
    container.append(button)
  })
}

const FOLDER_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'

function renderFolderRows() {
  const list = $('folderList')
  list.textContent = ''

  if (!state.browse.folders.length) {
    const empty = document.createElement('div')
    empty.className = 'folder-empty'
    empty.textContent = 'No sub-folders here.'
    list.append(empty)
    return
  }

  for (const folder of state.browse.folders) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = folder.hidden ? 'folder-row hidden-folder' : 'folder-row'
    row.title = folder.path
    row.innerHTML = FOLDER_ICON
    const label = document.createElement('span')
    label.textContent = folder.name
    row.append(label)
    row.addEventListener('click', () => browse(folder.path))
    row.addEventListener('dblclick', () => openFolderFromPicker(folder.path))
    list.append(row)
  }
}

async function openFolderFromPicker(dir) {
  try {
    await openFolder(dir)
  } catch (error) {
    toast(error.message, 'error')
    $('picker').hidden = false
  }
}

/* -------------------------------------------------------------------- wiring */

function wireEvents() {
  $('folderButton').addEventListener('click', () => void pickFolder())

  $('tagInput').addEventListener('input', (event) => {
    state.filter = event.target.value
    renderTags()
  })

  $('tagInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      const value = $('tagInput').value.trim()
      if (!value) return clearTag()
      const known = tagCounts().find((tag) => tag.name.toLowerCase() === value.toLowerCase())
      selectTag(known ? known.name : value)
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      clearTag()
      event.target.blur()
    }
  })

  $('clearTagButton').addEventListener('click', clearTag)
  $('updateButton').addEventListener('click', saveChanges)
  $('discardButton').addEventListener('click', discardChanges)

  $('newTagForm').addEventListener('submit', (event) => {
    event.preventDefault()
    const name = $('newTagInput').value.trim()
    if (!name) {
      $('newTagInput').focus()
      return
    }
    selectTag(name)
  })

  $('newTagInput').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeNewTag()
      focusTagInput()
    }
  })

  // Click outside the little form closes it (the "+" chip reopens it).
  document.addEventListener('pointerdown', (event) => {
    const form = $('newTagForm')
    if (!form || form.hidden) return
    if (form.contains(event.target) || event.target.closest?.('.chip-add')) return
    closeNewTag()
  })

  $('grid').addEventListener('click', (event) => {
    const cell = event.target.closest('.cell')
    if (cell) toggleImage(cell.dataset.base)
  })

  $('pickerClose').addEventListener('click', () => {
    $('picker').hidden = true
  })

  $('upButton').addEventListener('click', () => {
    if (state.browse.parent) browse(state.browse.parent)
  })

  $('openButton').addEventListener('click', () => openFolderFromPicker(state.browse.dir))

  $('pathForm').addEventListener('submit', (event) => {
    event.preventDefault()
    browse($('pathInput').value.trim())
  })

  $('chooseFolderButton').addEventListener('click', () => void pickFolder())

  $('directoryInput').addEventListener('change', (event) => {
    const files = event.target.files
    if (files && files.length) {
      openDirectoryInput(files).catch((error) => toast(error.message, 'error'))
    }
    event.target.value = ''
  })

  document.addEventListener('keydown', (event) => {
    const typing = event.target instanceof HTMLInputElement

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      saveChanges()
      return
    }

    if (event.key === 'Escape') {
      if (!$('newTagForm').hidden) {
        closeNewTag()
        focusTagInput()
        return
      }
      if (!$('picker').hidden) {
        // The static build has nothing to go back to before a folder is picked.
        if (state.dir) $('picker').hidden = true
        return
      }
      if (!typing && state.currentTag) {
        clearTag()
        return
      }
    }

    if (event.key === '/' && !typing && !$('workspace').hidden) {
      event.preventDefault()
      $('tagInput').focus()
    }
  })
}

/* ---------------------------------------------------------------------- boot */

async function boot() {
  wireEvents()
  state.mode = await detectMode()

  if (state.mode === 'static') {
    document.body.classList.add('static-mode')
    $('pickerTitle').textContent = 'Choose a folder'
    $('pickerSub').textContent =
      'Tagboard reads the .png images and .txt tag files in that folder — directly in this browser.'
    $('pickerClose').hidden = true
    renderStaticPicker()
    $('picker').hidden = false
    return
  }

  const params = new URLSearchParams(window.location.search)
  const fromUrl = params.get('dir')
  let remembered = ''
  try {
    remembered = localStorage.getItem(STORAGE_KEY) || ''
  } catch {
    remembered = ''
  }

  for (const candidate of [fromUrl, remembered]) {
    if (!candidate) continue
    try {
      await openFolder(candidate)
      return
    } catch {
      /* fall through to the picker */
    }
  }

  await openPicker(fromUrl || remembered || '')
}

void boot()
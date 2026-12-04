/** Global tag dictionary, kept in IndexedDB instead of `data/tags.json`. */
import { normalizeTag } from '../../utils/tags'
import { readMeta, writeMeta } from './storage'

const TAGS_KEY = 'global-tags'

function normalize(values: string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    const tag = normalizeTag(raw.replace(/,/g, ' '))
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(tag)
  }
  return result
}

export async function getTags(): Promise<string[]> {
  const stored = await readMeta<string[]>(TAGS_KEY, [])
  return Array.isArray(stored) ? normalize(stored) : []
}

export async function addTags(values: string[]): Promise<string[]> {
  const incoming = normalize(values)
  if (!incoming.length) return getTags()
  const current = await getTags()
  const seen = new Set(current.map((tag) => tag.toLowerCase()))
  let changed = false
  for (const tag of incoming) {
    if (seen.has(tag.toLowerCase())) continue
    current.push(tag)
    seen.add(tag.toLowerCase())
    changed = true
  }
  if (changed) await writeMeta(TAGS_KEY, current)
  return current
}
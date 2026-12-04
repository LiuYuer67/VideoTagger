/**
 * IndexedDB storage for the degraded (no-backend) build.
 *
 * The local app keeps projects in `data/projects`; here the same project JSON
 * lives in the browser. Everything is namespaced to this origin, so a GitHub
 * Pages deployment keeps its own copy per browser.
 */
import { ApiError } from '../api'

const DB_NAME = 'videotagger-browser'
const DB_VERSION = 1

export const PROJECTS_STORE = 'projects'
export const META_STORE = 'meta'

export type StoreName = typeof PROJECTS_STORE | typeof META_STORE

interface MetaRecord {
  key: string
  value: unknown
}

let opening: Promise<IDBDatabase> | null = null

function storageError(cause?: unknown): ApiError {
  if (cause) console.warn('VideoTagger browser storage:', cause)
  return new ApiError(
    'This browser is blocking local storage, so projects cannot be saved. Allow site data for this page (or leave private browsing) and reload.',
    'STORAGE_UNAVAILABLE',
  )
}

function openDatabase(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(storageError('indexedDB is unavailable'))
      return
    }
    let request: IDBOpenDBRequest
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch (error) {
      reject(storageError(error))
      return
    }
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: 'project_id' })
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(storageError(request.error))
  }).catch((error: unknown) => {
    opening = null
    throw error
  })
  return opening
}

export async function readAll<T>(name: StoreName): Promise<T[]> {
  const db = await openDatabase()
  return new Promise<T[]>((resolve, reject) => {
    const transaction = db.transaction(name, 'readonly')
    const request = transaction.objectStore(name).getAll()
    request.onsuccess = () => resolve((request.result as T[] | undefined) ?? [])
    request.onerror = () => reject(storageError(request.error))
  })
}

export async function readOne<T>(name: StoreName, key: string): Promise<T | undefined> {
  const db = await openDatabase()
  return new Promise<T | undefined>((resolve, reject) => {
    const transaction = db.transaction(name, 'readonly')
    const request = transaction.objectStore(name).get(key)
    request.onsuccess = () => resolve(request.result as T | undefined)
    request.onerror = () => reject(storageError(request.error))
  })
}

export async function writeOne(name: StoreName, value: unknown): Promise<void> {
  const db = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite')
    transaction.objectStore(name).put(value)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(storageError(transaction.error))
    transaction.onabort = () => reject(storageError(transaction.error))
  })
}

export async function removeOne(name: StoreName, key: string): Promise<void> {
  const db = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(name, 'readwrite')
    transaction.objectStore(name).delete(key)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(storageError(transaction.error))
    transaction.onabort = () => reject(storageError(transaction.error))
  })
}

export async function readMeta<T>(key: string, fallback: T): Promise<T> {
  try {
    const record = await readOne<MetaRecord>(META_STORE, key)
    return record === undefined ? fallback : (record.value as T)
  } catch {
    return fallback
  }
}

export async function writeMeta(key: string, value: unknown): Promise<void> {
  await writeOne(META_STORE, { key, value })
}
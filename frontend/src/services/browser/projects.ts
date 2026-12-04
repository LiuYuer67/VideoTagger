/**
 * Projects for the degraded build.
 *
 * Same JSON shape and the same identifiers as `data/projects/<id>.json`, but
 * stored in IndexedDB. The video itself is never stored: a project reopens once
 * the user picks the same file again in this tab.
 */
import type {
  Annotation,
  BoundingBox,
  Project,
  ProjectEnvelope,
  ProjectSummary,
  VideoRef,
} from '../../types'
import { mergeUniqueTags } from '../../utils/tags'
import { ApiError } from '../api'
import {
  PROJECTS_STORE,
  readAll,
  readOne,
  removeOne,
  writeOne,
} from './storage'
import { isLoaded } from './videoSession'

const PROJECT_ID = /^[A-Za-z0-9_-]{1,80}$/
const ANNOTATION_ID = /^[A-Za-z0-9_.:-]{1,100}$/

function nowIso(): string {
  return new Date().toISOString()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function invalidProject(reason: string): ApiError {
  return new ApiError(
    `This project file is not valid (${reason}).`,
    'INVALID_PROJECT',
    422,
  )
}

function cleanBox(raw: unknown): BoundingBox | null {
  if (!raw || typeof raw !== 'object') return null
  const box = raw as Record<string, unknown>
  const x = Number(box.x)
  const y = Number(box.y)
  const width = Number(box.width)
  const height = Number(box.height)
  if (![x, y, width, height].every((value) => Number.isFinite(value))) return null
  const left = clamp(x, 0, 1)
  const top = clamp(y, 0, 1)
  const right = clamp(left + Math.max(0, width), 0, 1)
  const bottom = clamp(top + Math.max(0, height), 0, 1)
  if (right - left < 0.001 || bottom - top < 0.001) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

function cleanVideo(raw: unknown): VideoRef {
  if (!raw || typeof raw !== 'object') throw invalidProject('missing video')
  const video = raw as Record<string, unknown>
  const videoId = String(video.video_id ?? '')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(videoId)) throw invalidProject('invalid video id')
  const duration = Number(video.duration)
  const width = Math.round(Number(video.width))
  const height = Math.round(Number(video.height))
  const fps = Number(video.fps)
  if (!Number.isFinite(duration) || duration <= 0) throw invalidProject('invalid duration')
  if (!Number.isFinite(width) || width <= 0) throw invalidProject('invalid width')
  if (!Number.isFinite(height) || height <= 0) throw invalidProject('invalid height')
  if (!Number.isFinite(fps) || fps <= 0) throw invalidProject('invalid frame rate')
  const filename = String(video.filename ?? '').replace(/[\\/]/g, '_').slice(0, 255)
  return {
    source_url: String(video.source_url ?? '').slice(0, 2048),
    video_id: videoId,
    filename: filename || `${videoId}.mp4`,
    title: String(video.title ?? '').slice(0, 500),
    duration,
    width,
    height,
    fps,
  }
}

function cleanAnnotations(raw: unknown, video: VideoRef): Annotation[] {
  if (!Array.isArray(raw)) throw invalidProject('missing annotations')
  const annotations: Annotation[] = []
  const seen = new Set<string>()
  const maxFrame = Math.ceil(video.duration * video.fps) + 1

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const bbox = cleanBox(entry.bbox)
    if (!bbox) continue
    let id = String(entry.id ?? '')
    if (!ANNOTATION_ID.test(id) || seen.has(id)) id = `ann-${crypto.randomUUID()}`
    seen.add(id)
    let frame = Math.max(0, Math.round(Number(entry.frame_index) || 0))
    frame = Math.min(frame, maxFrame)
    const timestamp = clamp(Number(entry.timestamp) || frame / video.fps, 0, video.duration)
    const tags = Array.isArray(entry.tags)
      ? mergeUniqueTags(
          [],
          entry.tags.filter((tag): tag is string => typeof tag === 'string'),
        )
      : []
    annotations.push({ id, timestamp, frame_index: frame, bbox, tags })
  }
  return annotations
}

function sanitize(input: unknown): Project {
  if (!input || typeof input !== 'object') {
    throw invalidProject('not a VideoTagger project')
  }
  const candidate = input as Record<string, unknown>
  if (candidate.version !== 1) throw invalidProject('unsupported version')
  const projectId = String(candidate.project_id ?? '')
  if (!PROJECT_ID.test(projectId)) throw invalidProject('invalid project id')
  const video = cleanVideo(candidate.video)
  const annotations = cleanAnnotations(candidate.annotations, video)
  const createdAt = String(candidate.created_at ?? '')
  const updatedAt = String(candidate.updated_at ?? '')
  return {
    version: 1,
    project_id: projectId,
    video,
    annotations,
    created_at: Number.isNaN(Date.parse(createdAt)) ? nowIso() : createdAt,
    updated_at: Number.isNaN(Date.parse(updatedAt)) ? nowIso() : updatedAt,
  }
}

function summaryFor(project: Project): ProjectSummary {
  return {
    project_id: project.project_id,
    title: project.video.title || project.video.source_url || project.video.video_id,
    video_id: project.video.video_id,
    duration: project.video.duration,
    annotation_count: project.annotations.length,
    created_at: project.created_at,
    updated_at: project.updated_at,
    video_available: isLoaded(project.video.video_id),
  }
}

async function persist(next: Project, existing: Project | null): Promise<Project> {
  const saved: Project = {
    ...next,
    created_at: existing?.created_at || next.created_at || nowIso(),
    updated_at: nowIso(),
  }
  await writeOne(PROJECTS_STORE, saved)
  return saved
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const rows = await readAll<Project>(PROJECTS_STORE)
  const summaries: ProjectSummary[] = []
  for (const row of rows) {
    try {
      summaries.push(summaryFor(sanitize(row)))
    } catch {
      // A single unreadable record must not hide the rest of the library.
      console.warn('Skipping an unreadable browser project', row?.project_id)
    }
  }
  summaries.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  return summaries
}

export async function getProject(projectId: string): Promise<ProjectEnvelope> {
  const stored = await readOne<Project>(PROJECTS_STORE, projectId)
  if (!stored) {
    throw new ApiError('Project not found.', 'PROJECT_NOT_FOUND', 404)
  }
  const project = sanitize(stored)
  return { project, video_available: isLoaded(project.video.video_id) }
}

export async function createProject(project: Project): Promise<Project> {
  const clean = sanitize(project)
  const existing = await readOne<Project>(PROJECTS_STORE, clean.project_id)
  if (existing) {
    throw new ApiError(
      'A project with this identifier already exists.',
      'PROJECT_EXISTS',
      409,
    )
  }
  return persist(clean, null)
}

export async function updateProject(project: Project): Promise<Project> {
  const clean = sanitize(project)
  const existing = await readOne<Project>(PROJECTS_STORE, clean.project_id)
  if (!existing) {
    throw new ApiError('Project not found.', 'PROJECT_NOT_FOUND', 404)
  }
  return persist(clean, existing)
}

export async function importProject(input: Project): Promise<Project> {
  const clean = sanitize(input)
  const existing = await readOne<Project>(PROJECTS_STORE, clean.project_id)
  if (existing) {
    clean.project_id = crypto.randomUUID().replace(/-/g, '')
    clean.created_at = nowIso()
  }
  return persist(clean, null)
}

export async function deleteProject(projectId: string): Promise<void> {
  const existing = await readOne<Project>(PROJECTS_STORE, projectId)
  if (!existing) {
    throw new ApiError('Project not found.', 'PROJECT_NOT_FOUND', 404)
  }
  await removeOne(PROJECTS_STORE, projectId)
}

/* -------------------------------------------------------------- data portability */

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export function exportFilenameFor(project: Project): string {
  const base = (project.video.title || project.video.video_id || 'project')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 60)
    .replace(/[._-]+$/, '')
  return `${base || 'project'}.videotagger.json`
}

/**
 * Projects live in this browser only, so a JSON copy is the way to move one to
 * the local app (which imports exactly this file).
 */
export async function downloadProjectJson(projectId: string): Promise<void> {
  const { project } = await getProject(projectId)
  downloadBlob(
    new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }),
    exportFilenameFor(project),
  )
}

/** Attach a freshly picked video to a stored project and remember the change. */
export function withVideo(project: Project, video: VideoRef): {
  project: Project
  videoChanged: boolean
} {
  return {
    project: { ...project, video },
    videoChanged: project.video.video_id !== video.video_id,
  }
}
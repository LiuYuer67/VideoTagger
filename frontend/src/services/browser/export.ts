/**
 * In-browser export: every annotation becomes a full-resolution PNG crop plus a
 * comma-separated TXT file, exactly like the FFmpeg pipeline, and the whole set
 * arrives as one ZIP download.
 */
import type { Annotation, ExportResult, Project } from '../../types'
import { ApiError } from '../api'
import {
  createVideoElement,
  getSession,
  releaseVideoElement,
  seekTo,
  waitForMetadata,
  waitForPresentedFrame,
} from './videoSession'
import { createZip, type ZipEntry } from './zip'

export type ExportProgressHandler = (progress: number, message: string) => void

const encoder = new TextEncoder()
const WINDOWS_RESERVED = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
])

function slugify(value: string, fallback = 'video'): string {
  let text = (value || '').trim()
  text = text.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
  text = text.replace(/\s+/g, '_')
  text = text.replace(/[^\p{L}\p{N}._-]+/gu, '_')
  text = text.replace(/_+/g, '_').replace(/^[ ._-]+|[ ._-]+$/g, '')
  if (!text) text = fallback
  if (WINDOWS_RESERVED.has(text.toUpperCase())) text = `_${text}`
  return text.slice(0, 60).replace(/[ ._-]+$/, '') || fallback
}

function exportTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

/** Same clamping the backend applies before handing a box to FFmpeg. */
function safeCrop(
  annotation: Annotation,
  width: number,
  height: number,
): [number, number, number, number] {
  const x = Math.max(0, Math.min(width - 1, Math.round(annotation.bbox.x * width)))
  const y = Math.max(0, Math.min(height - 1, Math.round(annotation.bbox.y * height)))
  const cropWidth = Math.max(
    1,
    Math.min(width - x, Math.round(annotation.bbox.width * width)),
  )
  const cropHeight = Math.max(
    1,
    Math.min(height - y, Math.round(annotation.bbox.height * height)),
  )
  return [x, y, cropWidth, cropHeight]
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(
          new ApiError(
            'A crop could not be encoded as PNG. The video may use a codec this browser cannot draw.',
            'EXPORT_WRITE_FAILED',
            500,
          ),
        )
        return
      }
      blob
        .arrayBuffer()
        .then((buffer) => resolve(new Uint8Array(buffer)))
        .catch(reject)
    }, 'image/png')
  })
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

interface FrameGroup {
  frame: number
  items: Array<{ ordinal: number; annotation: Annotation }>
}

function groupByFrame(annotations: Annotation[]): FrameGroup[] {
  const groups: FrameGroup[] = []
  annotations.forEach((annotation, index) => {
    const ordinal = index + 1
    const last = groups[groups.length - 1]
    if (last && last.frame === annotation.frame_index) {
      last.items.push({ ordinal, annotation })
    } else {
      groups.push({ frame: annotation.frame_index, items: [{ ordinal, annotation }] })
    }
  })
  return groups
}

export async function exportProject(
  project: Project,
  onProgress?: ExportProgressHandler,
): Promise<ExportResult> {
  const session = getSession(project.video.video_id)
  if (!session) {
    throw new ApiError(
      'The source video is no longer loaded in this tab. Open the video file again, then export.',
      'VIDEO_MISSING',
      404,
    )
  }
  if (!project.annotations.length) {
    throw new ApiError('There are no tagged regions to export yet.', 'NOTHING_TO_EXPORT', 422)
  }

  const annotations = [...project.annotations].sort(
    (a, b) =>
      a.timestamp - b.timestamp ||
      a.frame_index - b.frame_index ||
      a.id.localeCompare(b.id),
  )
  const fps = project.video.fps > 0 ? project.video.fps : 30

  onProgress?.(0, 'Preparing export...')
  // Link-loaded clips must be fetched in the same CORS mode as the filmstrip,
  // otherwise the canvas would be tainted and toBlob() would fail.
  const element = createVideoElement(session.url, { crossOrigin: session.crossOrigin })

  try {
    await waitForMetadata(element)
    const width = element.videoWidth || project.video.width
    const height = element.videoHeight || project.video.height
    const duration = Number.isFinite(element.duration)
      ? element.duration
      : project.video.duration

    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) {
      throw new ApiError(
        'This browser could not provide a drawing surface for the crops.',
        'EXPORT_FAILED',
        500,
      )
    }

    const entries: ZipEntry[] = []
    let emptyTags = 0
    let done = 0
    const groups = groupByFrame(annotations)

    for (const group of groups) {
      const first = group.items[0].ordinal
      const last = group.items[group.items.length - 1].ordinal
      onProgress?.(
        (done / annotations.length) * 100,
        first === last
          ? `Exporting ${first} of ${annotations.length}...`
          : `Exporting ${first}–${last} of ${annotations.length}...`,
      )

      // The middle of the frame's display interval is the most reliable place
      // to land on that exact frame in every browser.
      const target = Math.min(
        Math.max(0, (group.frame + 0.5) / fps),
        Math.max(0, duration - 0.001),
      )
      onProgress?.((done / annotations.length) * 100, `Seeking frame ${group.frame}...`)
      await seekTo(element, target)
      await waitForPresentedFrame(element)

      for (const item of group.items) {
        const [x, y, cropWidth, cropHeight] = safeCrop(item.annotation, width, height)
        if (canvas.width !== cropWidth) canvas.width = cropWidth
        if (canvas.height !== cropHeight) canvas.height = cropHeight
        context.clearRect(0, 0, cropWidth, cropHeight)
        context.drawImage(element, x, y, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight)

        const png = await canvasToPng(canvas)
        entries.push({ name: `${item.ordinal}.png`, data: png })

        if (!item.annotation.tags.length) emptyTags += 1
        entries.push({
          name: `${item.ordinal}.txt`,
          data: encoder.encode(item.annotation.tags.join(', ')),
        })

        done += 1
        onProgress?.(
          (done / annotations.length) * 100,
          `Exported ${done} of ${annotations.length}`,
        )
      }
    }

    const now = new Date()
    const folderName = `${slugify(project.video.title || project.video.video_id)}_export_${exportTimestamp(now)}`
    const filename = `${folderName}.zip`

    let archive: Uint8Array
    try {
      archive = createZip(entries, now)
    } catch (error) {
      throw new ApiError(
        error instanceof Error ? error.message : 'The archive could not be built.',
        'EXPORT_WRITE_FAILED',
        500,
      )
    }
    onProgress?.(100, 'Packaging the archive...')
    downloadBlob(new Blob([archive], { type: 'application/zip' }), filename)

    return {
      folder_name: folderName,
      path: filename,
      image_count: annotations.length,
      tag_file_count: annotations.length,
      empty_tag_count: emptyTags,
      total_bytes: entries.reduce((sum, entry) => sum + entry.data.length, 0),
      width,
      height,
    }
  } finally {
    releaseVideoElement(element)
  }
}
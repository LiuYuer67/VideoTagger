/**
 * The one place the UI talks to, so every screen works in both modes:
 *
 * - `server`: the local FastAPI backend (unchanged behaviour).
 * - `browser`: a static deployment with no backend. Projects live in IndexedDB,
 *   the video is a local file the user picks, and export runs in the tab.
 */
import type {
  HealthInfo,
  Project,
  ProjectEnvelope,
  ProjectSummary,
  VideoInfo,
} from '../types'
import { currentMode } from '../stores/appModeStore'
import { ApiError, api } from './api'
import * as browserProjects from './browser/projects'
import * as browserTags from './browser/tags'
import { getSession } from './browser/videoSession'

const degraded = () => currentMode() === 'browser'

const BROWSER_HEALTH: HealthInfo = {
  name: 'VideoTagger (browser)',
  version: '1.0',
  status: 'browser',
  ffmpeg: false,
  ffprobe: false,
  ytdlp: false,
  frontend_built: true,
}

function unsupported(feature: string): never {
  throw new ApiError(
    `${feature} needs the local VideoTagger server. This browser-only build keeps the video, the projects and the export on your machine instead.`,
    'UNSUPPORTED_IN_BROWSER',
    400,
  )
}

export const backend = {
  isDegraded: degraded,

  health: (): Promise<HealthInfo> =>
    degraded() ? Promise.resolve(BROWSER_HEALTH) : api.health(),

  getTags: (): Promise<{ tags: string[] }> =>
    degraded() ? browserTags.getTags().then((tags) => ({ tags })) : api.getTags(),

  addTags: (tags: string[]): Promise<{ tags: string[] }> =>
    degraded() ? browserTags.addTags(tags).then((next) => ({ tags: next })) : api.addTags(tags),

  listProjects: (): Promise<ProjectSummary[]> =>
    degraded() ? browserProjects.listProjects() : api.listProjects(),

  getProject: (projectId: string): Promise<ProjectEnvelope> =>
    degraded() ? browserProjects.getProject(projectId) : api.getProject(projectId),

  createProject: (project: Project): Promise<Project> =>
    degraded() ? browserProjects.createProject(project) : api.createProject(project),

  updateProject: (project: Project): Promise<Project> =>
    degraded() ? browserProjects.updateProject(project) : api.updateProject(project),

  importProject: (project: Project): Promise<Project> =>
    degraded() ? browserProjects.importProject(project) : api.importProject(project),

  deleteProject: (projectId: string): Promise<void> =>
    degraded() ? browserProjects.deleteProject(projectId) : api.deleteProject(projectId),

  downloadProjectJson: (projectId: string): Promise<void> =>
    browserProjects.downloadProjectJson(projectId),

  getVideo: (videoId: string): Promise<VideoInfo> => {
    if (!degraded()) return api.getVideo(videoId)
    const session = getSession(videoId)
    if (!session) {
      throw new ApiError(
        'That video is not loaded in this tab. Pick the video file again to continue.',
        'VIDEO_MISSING',
        404,
      )
    }
    return Promise.resolve(session.info)
  },

  /* Server-only operations. The UI routes around them in browser mode; these
     guards keep a stray call harmless instead of hitting a 404 page. */
  startVideoLoad: (url: string): Promise<{ job_id: string; video_id: string }> =>
    degraded() ? unsupported('Loading a YouTube video') : api.startVideoLoad(url),

  getVideoJob: (jobId: string) =>
    degraded() ? unsupported('Loading a YouTube video') : api.getVideoJob(jobId),

  startExport: (projectId: string): Promise<{ job_id: string }> =>
    degraded() ? unsupported('Server-side export') : api.startExport(projectId),

  getExportJob: (jobId: string) =>
    degraded() ? unsupported('Server-side export') : api.getExportJob(jobId),

  openExportFolder: (folderName: string): Promise<void> =>
    degraded() ? unsupported('Opening a folder on disk') : api.openExportFolder(folderName),
}
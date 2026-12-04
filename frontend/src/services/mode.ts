/**
 * Where the app is running.
 *
 * `server`  — the FastAPI backend answered, so videos are downloaded, cached and
 *             exported on this machine exactly as before.
 * `browser` — no backend (for example a static GitHub Pages deployment). Videos
 *             come from a local file the user picks and the work happens in the
 *             tab, so the feature set is deliberately reduced.
 */
export type AppMode = 'server' | 'browser'

type ProbeResult = AppMode | 'retry'

const OVERRIDE = (import.meta.env.VITE_APP_MODE as string | undefined)
  ?.trim()
  .toLowerCase()

/** Build-time override, mainly useful for deployments with no probe at all. */
export function readModeOverride(): AppMode | null {
  if (OVERRIDE === 'browser' || OVERRIDE === 'degraded' || OVERRIDE === 'static') {
    return 'browser'
  }
  if (OVERRIDE === 'server' || OVERRIDE === 'local') return 'server'
  return null
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/**
 * One health probe.
 *
 * A static host answers the endpoint with its 404 page (or its SPA shell), so a
 * missing JSON identity marks the app as degraded. A 5xx or an unreachable host
 * is ambiguous — a dev server answers with an error while the backend is still
 * starting — so it asks for a retry instead of latching to browser mode.
 */
async function probe(): Promise<ProbeResult> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 2500)
  try {
    const response = await fetch(new URL('api/health', document.baseURI), {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (response.status >= 500) return 'retry'
    if (!response.ok) return 'browser'
    const payload = (await response.json().catch(() => null)) as { name?: unknown } | null
    return typeof payload?.name === 'string' ? 'server' : 'browser'
  } catch {
    return 'retry'
  } finally {
    window.clearTimeout(timer)
  }
}

export async function detectMode(): Promise<AppMode> {
  const override = readModeOverride()
  if (override) return override
  if (typeof window === 'undefined') return 'server'

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await probe()
    if (result !== 'retry') return result
    if (attempt < 2) await sleep(700)
  }
  return 'browser'
}
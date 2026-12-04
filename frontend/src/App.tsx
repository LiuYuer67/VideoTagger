import { Component, useEffect } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { VideoSelection } from './pages/VideoSelection'
import { TaggingWorkspace } from './pages/TaggingWorkspace'
import { ToastHost } from './components/ui/ToastHost'
import { Wordmark } from './components/ui/Logo'
import { useProjectStore } from './stores/projectStore'
import { useAppMode } from './stores/appModeStore'
import { toast } from './stores/toastStore'
import { detectMode } from './services/mode'
import { backend } from './services/backend'
import { Button } from './components/ui/Button'
import { mergeUniqueTags } from './utils/tags'

class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('VideoTagger UI crashed', error, info)
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-full items-center justify-center bg-ink-950 px-6">
          <div className="max-w-md rounded-xl border border-ink-700 bg-ink-850 p-7 text-center shadow-panel">
            <span className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-lg border border-amber-500/25 bg-amber-500/10 text-amber-400">
              <TriangleAlert className="h-5 w-5" />
            </span>
            <h1 className="text-[15px] font-semibold text-zinc-100">The workspace hit a snag</h1>
            <p className="mt-2 text-[11.5px] leading-relaxed text-zinc-500">
              Your saved project files are untouched. Reload the app; if you had unsaved changes, a
              local recovery draft may be available when you reopen the project.
            </p>
            <Button
              variant="primary"
              className="mx-auto mt-5"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => window.location.reload()}
            >
              Reload VideoTagger
            </Button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

function BootSplash() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-ink-950">
      <Wordmark />
      <span className="flex items-center gap-2 text-[10.5px] text-zinc-600">
        <span className="h-3 w-3 animate-spin rounded-full border border-ink-600 border-t-accent" />
        Starting VideoTagger...
      </span>
    </div>
  )
}

export default function App() {
  const mode = useAppMode((state) => state.mode)
  const setMode = useAppMode((state) => state.setMode)
  const hasProject = useProjectStore((state) => Boolean(state.project))
  const setGlobalTags = useProjectStore((state) => state.setGlobalTags)

  useEffect(() => {
    let cancelled = false
    void detectMode().then((next) => {
      if (!cancelled) setMode(next)
    })
    return () => {
      cancelled = true
    }
  }, [setMode])

  useEffect(() => {
    // Wait for the probe: the dictionary lives on the backend or in this tab.
    if (mode === 'unknown') return
    backend
      .getTags()
      .then(({ tags }) =>
        setGlobalTags(mergeUniqueTags(useProjectStore.getState().globalTags, tags)),
      )
      .catch(() => {
        toast.warning(
          'Tag dictionary unavailable',
          'You can still tag, but previous tags will not be suggested this session.',
        )
      })
  }, [mode, setGlobalTags])

  if (mode === 'unknown') return <BootSplash />

  return (
    <AppErrorBoundary>
      <div className="h-full min-h-0">
        {hasProject ? <TaggingWorkspace /> : <VideoSelection />}
        <ToastHost />
      </div>
    </AppErrorBoundary>
  )
}
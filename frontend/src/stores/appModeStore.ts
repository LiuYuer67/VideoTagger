import { create } from 'zustand'
import type { AppMode } from '../services/mode'

interface AppModeStore {
  /** `unknown` until the startup probe settles; nothing renders before then. */
  mode: AppMode | 'unknown'
  setMode: (mode: AppMode) => void
}

export const useAppMode = create<AppModeStore>((set) => ({
  mode: 'unknown',
  setMode: (mode) => set({ mode }),
}))

/**
 * Synchronous read for service code. Pages only mount after `App` resolved the
 * mode, so this never observes `unknown` during a request.
 */
export function currentMode(): AppMode {
  return useAppMode.getState().mode === 'server' ? 'server' : 'browser'
}

export function isDegraded(): boolean {
  return currentMode() === 'browser'
}
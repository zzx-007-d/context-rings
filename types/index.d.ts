// The context as the row shows it.
export type Context = {
  // Tokens in the conversation now.
  total: number
  // Where the ring is full: the auto-compaction point, or the window without it.
  max: number
  // Where auto-compaction runs; null when it's off.
  threshold: number | null
}

// One plan limit (5 hours, 7 days, spend…), as a share used, and when it
// resets, in $.clock.now()'s milliseconds (null when not known).
export type Limit = { kind: string; percent: number; resetsAt: number | null }

// The prompt cache: when it runs out, in $.clock.now()'s milliseconds, and how
// long it lives after each request.
export type Cache = { expiresAt: number | null; ttlMs: number }

// The Master prompt button: ready, waiting for the rewrite, or offering to put
// the draft back.
export type Master = 'idle' | 'working' | 'undo'

declare module 'claude-code' {
  interface PluginState {
    'context-rings': {
      context: Context | null
      limits: Limit[]
      cache: Cache | null
      now: number
      isShown: boolean
      master: Master
      isCompacting: boolean
    }
  }
}

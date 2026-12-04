/** One usage-limit window: how much is used, 0 to 100, and when it resets. */
export type Gauge = { percent: number; resetsAt?: string }

/** The prompt cache as the bar shows it. */
export type Cache = {
  isWarm: boolean
  /** Whole minutes until it goes cold; 0 when cold. */
  minutesLeft: number
  /** How long it stays warm after a request, in minutes (60 or 5). */
  ttlMinutes: number
}

/** What the bar draws, read from Claude Code's own figures (no model calls). */
export type Snapshot = {
  /** Context window fill, 0 to 100; absent before the first response. */
  context?: number
  contextTokens?: number
  contextWindow: number
  fiveHour?: Gauge
  sevenDay?: Gauge
  /** Absent before the first response. */
  cache?: Cache
}

/** The Master prompt button's state. */
export type Master = {
  isBusy: boolean
  /** The draft as it was before the last rewrite, for Undo. */
  original?: string
}

declare module 'claude-code' {
  interface PluginState {
    'master-bar': {
      snapshot: Shaped<Snapshot | null>
      master: Shaped<Master>
    }
  }
}

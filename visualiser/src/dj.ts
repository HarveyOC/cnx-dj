// The bridge to the player core (Player.html), set up by Visualiser.html as window.DJ.

export type QueueItem = {
  id: string
  videoId: string
  title: string
  channel: string
  seconds: number
  thumb: string
  requester: string
  time: string
}

/** What is playing: a queue item (request), a base track, or the primary's report. */
export type Playing = {
  key?: string
  id?: string
  videoId: string
  title: string
  channel: string
  thumb: string
  by?: string
  requested?: boolean
  mode?: string
}

export type Snapshot = {
  loaded: boolean
  ready: boolean
  started: boolean
  paused: boolean // global pause
  mode: string
  playing: Playing | null
  queue: QueueItem[] // up next, without the song playing now
}

type Bridge = {
  snap: () => Snapshot
  position: () => { t: number; d: number; live: boolean }
  start: () => void
  setPaused: (paused: boolean) => void
  art: (videoId: string) => Promise<string> // the channel's profile picture, '' if none
  setMuted: (muted: boolean) => void
}

declare global {
  interface Window {
    DJ: Bridge
  }
}

export const dj = () => window.DJ

export function fmt(s: number) {
  s = Math.max(0, Math.round(s || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}


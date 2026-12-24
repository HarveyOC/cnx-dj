import { useEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { PauseIcon, PlayIcon, VolumeHighIcon, VolumeOffIcon } from '@hugeicons/core-free-icons'

import { dj, fmt, type QueueItem, type Snapshot } from './dj'

/** Re-renders whenever the player core changes something (it calls render()). */
function useSnapshot(): Snapshot {
  const [snap, setSnap] = useState(() => dj().snap())
  useEffect(() => {
    const on = () => setSnap(dj().snap())
    document.addEventListener('dj:render', on)
    return () => document.removeEventListener('dj:render', on)
  }, [])
  return snap
}

type Notice = { key: string; kind: 'request' | 'message'; lead: string; title: string; sub?: string }
const NOTICE_MS = 7000

/**
 * New requests (a playlist link's songs come as one) and messages from the player core, shown one at a
 * time in the band at the top.
 */
function useNotices(snap: Snapshot) {
  const [list, setList] = useState<Notice[]>([])
  const known = useRef<Set<string> | null>(null)
  const push = (n: Notice) => setList((l) => [...l, n])

  useEffect(() => {
    if (!snap.loaded) return
    const ids = snap.queue.map((i) => i.id)
    if (!known.current) {
      known.current = new Set(ids) // already queued when the page opened
      return
    }
    const fresh = snap.queue.filter((i) => !known.current!.has(i.id))
    ids.forEach((id) => known.current!.add(id))
    const byRequester = new Map<string, QueueItem[]>()
    fresh.forEach((i) => byRequester.set(i.requester, [...(byRequester.get(i.requester) ?? []), i]))
    byRequester.forEach((items, requester) => {
      const first = items[0]
      push({
        key: first.id,
        kind: 'request',
        lead: `${requester} just requested`,
        title: items.length > 1 ? `${items.length} songs` : first.title,
        sub: items.length > 1 ? undefined : first.channel,
      })
    })
  }, [snap])

  useEffect(() => {
    const on = (e: Event) => {
      const text = (e as CustomEvent<string>).detail
      if (text) push({ key: 'm' + Date.now() + Math.random(), kind: 'message', lead: '', title: text })
    }
    document.addEventListener('dj:msg', on)
    return () => document.removeEventListener('dj:msg', on)
  }, [])

  const current = list[0]
  useEffect(() => {
    if (!current) return
    const t = setTimeout(() => setList((l) => l.slice(1)), NOTICE_MS)
    return () => clearTimeout(t)
  }, [current?.key])
  return current
}

/** The channel's profile picture for the video playing (asked for once per video), or '' while unknown. */
function useChannelArt(videoId?: string) {
  const [art, setArt] = useState<{ id: string; url: string }>({ id: '', url: '' })
  useEffect(() => {
    if (!videoId) return
    let gone = false
    dj()
      .art(videoId)
      .then((url) => !gone && setArt({ id: videoId, url }))
      .catch(() => !gone && setArt({ id: videoId, url: '' }))
    return () => {
      gone = true
    }
  }, [videoId])
  return art.id === videoId ? art.url : ''
}

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The horizon: a row of bars across the screen that move to a simulated beat (browsers don't let a page
 * hear the YouTube player) and double as the progress bar: played bars are lit, the rest dim.
 * Below the bars, a faint reflection. Everything settles flat while paused.
 */
function Horizon({ active, live }: { active: boolean; live: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const on = useRef(active)
  on.current = active
  const isLive = useRef(live)
  isLive.current = live
  const [time, setTime] = useState(() => dj().position())

  useEffect(() => {
    let pos = dj().position()
    let at = performance.now()
    const poll = setInterval(() => {
      pos = dj().position()
      at = performance.now()
      setTime(pos)
    }, 250)

    const c = canvas.current!
    const ctx = c.getContext('2d')!
    const bars: { f: number; p: number; v: number }[] = []
    let raf = 0
    let last = performance.now()
    let level = 0 // 0 flat … 1 playing
    let beatAt = -10
    let nextBeat = 0

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const still = reduced()
      const t = still ? 0 : now / 1000
      const w = c.clientWidth
      const h = c.clientHeight
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
      }
      const step = 14
      const n = Math.max(1, Math.floor(w / step))
      while (bars.length < n) bars.push({ f: 0.7 + Math.random() * 2.4, p: Math.random() * Math.PI * 2, v: 0 })

      level += ((on.current ? 1 : 0) - level) * Math.min(1, dt * 3)
      if (on.current && !still && now / 1000 >= nextBeat) {
        beatAt = now / 1000
        const bpm = 116 + Math.random() * 12
        nextBeat = beatAt + (60 / bpm) * (Math.random() < 0.1 ? 0.5 : 1) // now and then a double hit
      }
      const kick = still ? 0 : Math.exp(-(now / 1000 - beatAt) / 0.18) * level

      const elapsed = on.current ? (now - at) / 1000 : 0
      const share = isLive.current ? 1 : pos.d ? Math.min(1, (pos.t + elapsed) / pos.d) : 0
      const head = share * w

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const base = h * 0.78 // the horizon line; bars rise above it, the reflection falls below
      const bw = 6
      for (let i = 0; i < n; i++) {
        const b = bars[i]
        const x = i * step + (w - n * step + step) / 2
        // A slow swell travels across, the beat lands hardest in the middle of the screen.
        const swell = 0.5 + 0.5 * Math.sin(t * 0.8 - i * 0.07)
        const wave = 0.5 + 0.5 * Math.sin(t * b.f * 2 + b.p)
        const middle = Math.sin((i / n) * Math.PI) ** 2
        const target = still ? 0.18 + 0.3 * wave : level * (0.08 + 0.42 * wave * (0.4 + 0.6 * swell)) + kick * (0.15 + 0.55 * middle)
        b.v += (target - b.v) * Math.min(1, dt * 18)
        const bh = 4 + (base - 8) * Math.min(1, b.v)
        const lit = x <= head
        ctx.fillStyle = lit ? '#25e2cc' : 'rgba(167,162,219,0.32)'
        ctx.beginPath()
        ctx.roundRect(x - bw / 2, base - bh, bw, bh, 3)
        ctx.fill()
        ctx.fillStyle = lit ? 'rgba(37,226,204,0.16)' : 'rgba(167,162,219,0.07)'
        ctx.beginPath()
        ctx.roundRect(x - bw / 2, base + 6, bw, Math.min(h - base - 6, bh * 0.35), 3)
        ctx.fill()
      }
      if (!isLive.current && pos.d) {
        ctx.fillStyle = '#f3f1ff'
        ctx.fillRect(Math.round(head) - 1, 0, 2, base)
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      clearInterval(poll)
    }
  }, [])

  return (
    <div className="absolute right-[480px] bottom-[6vh] left-[4vw]">
      <canvas ref={canvas} aria-hidden className="block h-[26vh] w-full" />
      <div className="mt-3 flex justify-between text-[22px] font-semibold text-haze tabular-nums">
        <span>{live ? 'Live' : fmt(time.t)}</span>
        <span>{live ? '' : time.d ? fmt(time.d) : '–'}</span>
      </div>
    </div>
  )
}

function duration(s: number) {
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

/** Right column: how many songs, how long, and the next five. */
function UpNext({ queue }: { queue: QueueItem[] }) {
  const total = queue.reduce((sum, i) => sum + (i.seconds || 0), 0)
  return (
    <section aria-label="Up next" className="absolute top-[18vh] right-[48px] w-[384px]">
      <h2 className="text-[34px] leading-none font-bold [font-stretch:80%]">Up next</h2>
      <p className="mt-2 text-[20px] font-medium text-haze">
        {queue.length ? `${queue.length === 1 ? '1 song' : `${queue.length} songs`}, ${duration(total)}` : 'Nothing queued'}
      </p>
      <ol className="mt-7 flex flex-col gap-5">
        {queue.slice(0, 5).map((i, n) => (
          <li key={i.id} className="grid grid-cols-[28px_1fr_auto] items-baseline gap-x-3">
            <span className="text-[20px] font-bold text-haze tabular-nums">{n + 1}</span>
            <span className="truncate text-[22px] leading-tight font-semibold">{i.title}</span>
            <span className="text-[18px] text-haze tabular-nums">{fmt(i.seconds)}</span>
            <span className="col-start-2 col-end-4 truncate text-[17px] text-haze">
              {i.requester}
              {i.time ? ` at ${i.time}` : ''}
            </span>
          </li>
        ))}
      </ol>
      {!queue.length && <p className="mt-2 text-[20px] text-haze">Request a song with the form.</p>}
      {queue.length > 5 && <p className="mt-5 pl-[40px] text-[18px] font-semibold text-haze">and {queue.length - 5} more</p>}
    </section>
  )
}

function RoundButton({ label, icon, onClick }: { label: string; icon: typeof PlayIcon; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-14 place-items-center rounded-full bg-dusk text-paper transition-[background-color,scale] duration-150 ease-out outline-none hover:bg-[#2f2978] focus-visible:ring-3 focus-visible:ring-signal focus-visible:ring-offset-3 focus-visible:ring-offset-night enabled:active:scale-[0.96]"
    >
      <HugeiconsIcon icon={icon} size={24} />
    </button>
  )
}

export function App() {
  const snap = useSnapshot()
  const notice = useNotices(snap)
  const [muted, setMuted] = useState(false)
  const playing = snap.playing
  const art = useChannelArt(playing?.videoId)
  const [badArt, setBadArt] = useState('')

  // Keep the mute when a new video loads.
  useEffect(() => dj().setMuted(muted), [muted, playing?.key])

  const songKey = playing?.key ?? playing?.videoId ?? 'none'
  const line = playing ? playing.by || '' : 'Request a song with the form'

  return (
    <div className="relative isolate h-screen w-screen overflow-hidden bg-[linear-gradient(180deg,#16133f_0%,#120f36_100%)] font-sans text-paper antialiased">
      <header className="absolute top-[48px] right-[48px] left-[4vw] flex items-center justify-between">
        <p className="text-[40px] leading-none font-extrabold tracking-[-0.01em] [font-stretch:75%]">CNX DJ</p>
        {snap.started && (
          <div className="flex gap-3">
            <RoundButton label={snap.paused ? 'Play' : 'Pause'} icon={snap.paused ? PlayIcon : PauseIcon} onClick={() => dj().setPaused(!snap.paused)} />
            <RoundButton label={muted ? 'Unmute' : 'Mute'} icon={muted ? VolumeOffIcon : VolumeHighIcon} onClick={() => setMuted((m) => !m)} />
          </div>
        )}
      </header>

      {/* What is playing: who asked, the title, the channel */}
      <main key={songKey} className="absolute top-[18vh] right-[480px] left-[4vw]">
        <p className="vis-arrive flex h-[1.7em] items-center gap-4 text-[clamp(20px,1.7vw,34px)] font-semibold text-signal">
          {snap.paused && <span className="rounded-full bg-signal px-4 leading-[1.5] text-night">Paused</span>}
          <span className="truncate">{line}</span>
        </p>
        <h1
          className="vis-arrive mt-[2vh] line-clamp-3 leading-[0.92] font-extrabold tracking-[-0.015em] [font-stretch:75%] [overflow-wrap:anywhere]"
          style={{ fontSize: 'clamp(56px, 7.4vw, 168px)', animationDelay: '100ms' }}
        >
          {playing ? playing.title : 'Nothing playing'}
        </h1>
        {playing?.channel && (
          <p className="vis-arrive mt-[3vh] flex items-center gap-4 text-[clamp(20px,1.6vw,32px)] font-medium text-haze" style={{ animationDelay: '200ms' }}>
            {art && badArt !== art && <img src={art} alt="" onError={() => setBadArt(art)} className="size-[1.8em] rounded-full bg-dusk object-cover" />}
            <span className="truncate">{playing.channel}</span>
          </p>
        )}
      </main>

      {playing && <Horizon key={songKey} active={!snap.paused} live={snap.mode === 'live'} />}

      <UpNext queue={snap.queue} />

      {/* A new request (or a message) across the top */}
      {notice && (
        <div
          key={notice.key}
          role="status"
          className={`vis-wipe absolute inset-x-0 top-0 z-10 flex h-[30vh] flex-col justify-center px-[4vw] ${notice.kind === 'request' ? 'bg-signal text-night' : 'bg-dusk text-paper'}`}
        >
          {notice.lead && <p className="text-[clamp(22px,2vw,40px)] font-semibold">{notice.lead}</p>}
          <p
            className={`truncate leading-[1] font-extrabold [font-stretch:75%] ${notice.kind === 'request' ? 'mt-2 text-[clamp(48px,5.6vw,120px)]' : 'text-[clamp(28px,2.6vw,52px)]'}`}
          >
            {notice.title}
          </p>
          {notice.sub && <p className="mt-2 truncate text-[clamp(20px,1.6vw,32px)] font-medium opacity-75">{notice.sub}</p>}
        </div>
      )}

      {/* Start: a click so the browser allows sound */}
      <div
        className={`fixed inset-0 z-20 flex flex-col items-center justify-center bg-night transition-opacity duration-300 ease-out ${snap.started ? 'pointer-events-none opacity-0' : ''}`}
      >
        <p className="text-[clamp(96px,14vw,280px)] leading-none font-extrabold [font-stretch:75%]">CNX DJ</p>
        <button
          type="button"
          disabled={!snap.ready}
          onClick={() => dj().start()}
          className="mt-10 flex items-center gap-3 rounded-full bg-signal py-4 pr-10 pl-8 text-[28px] font-bold text-night transition-[scale,opacity] duration-150 ease-out outline-none focus-visible:ring-3 focus-visible:ring-paper focus-visible:ring-offset-3 focus-visible:ring-offset-night enabled:active:scale-[0.96] disabled:opacity-50"
        >
          <HugeiconsIcon icon={PlayIcon} size={28} />
          {snap.ready ? 'Start' : 'Loading…'}
        </button>
        <p className="mt-5 text-[20px] text-haze">Click once so the browser allows sound.</p>
      </div>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { PauseIcon, PlayIcon, VolumeHighIcon, VolumeOffIcon } from '@hugeicons/core-free-icons'

import { GlassButton, GlassCard } from '@/components/liquid-glass'
import { GlassToast, GlassToastDescription, GlassToastTitle, GlassToaster, toast } from '@/components/liquid-glass/glass-toast'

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

/** A pop-up for every song that joins the queue (a playlist link's songs come as one). */
function useArrivals(snap: Snapshot) {
  const known = useRef<Set<string> | null>(null)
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
      const when = first.time ? ` · ${first.time}` : ''
      toast(items.length > 1 ? `${items.length} songs added` : first.title, {
        description: items.length > 1 ? `From ${requester}${when}` : `Requested by ${requester}${when}`,
        data: { thumb: first.thumb },
        duration: 7000,
      })
    })
  }, [snap])
}

/** Messages from the player core (a playlist that won't load, a video that's unavailable). */
function useMessages() {
  useEffect(() => {
    const on = (e: Event) => {
      const text = (e as CustomEvent<string>).detail
      if (text) toast(text)
    }
    document.addEventListener('dj:msg', on)
    return () => document.removeEventListener('dj:msg', on)
  }, [])
}

/** Slow drifting blobs of colour behind everything. */
function Background() {
  return (
    <div aria-hidden className="fixed inset-0 -z-10 overflow-hidden bg-[#05070b]">
      <div
        className="vis-drift-a absolute -top-[30vmax] -left-[20vmax] size-[80vmax] rounded-full"
        style={{ background: 'radial-gradient(closest-side, rgba(37,226,204,0.55), rgba(37,226,204,0) 72%)' }}
      />
      <div
        className="vis-drift-b absolute -right-[25vmax] -bottom-[35vmax] size-[85vmax] rounded-full"
        style={{ background: 'radial-gradient(closest-side, rgba(96,80,255,0.6), rgba(96,80,255,0) 72%)' }}
      />
      <div
        className="vis-drift-c absolute top-[10vh] right-[5vw] size-[55vmax] rounded-full"
        style={{ background: 'radial-gradient(closest-side, rgba(255,64,160,0.32), rgba(255,64,160,0) 72%)' }}
      />
      <div
        className="vis-drift-b absolute bottom-[-20vmax] left-[-10vmax] size-[50vmax] rounded-full"
        style={{ background: 'radial-gradient(closest-side, rgba(37,160,255,0.35), rgba(37,160,255,0) 72%)' }}
      />
      <div className="absolute inset-0" style={{ background: 'radial-gradient(ellipse at center, rgba(5,7,11,0) 55%, rgba(5,7,11,0.6) 100%)' }} />
    </div>
  )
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

// The ring's size: a square this wide, centred on the left edge of the screen, so half of it shows.
const RING = 'min(118vh, 100vw)'
const RADIUS = 0.36 // the ring's radius, as a share of the square

/**
 * The ring, half off the left edge: bars round it move to a simulated beat (browsers don't let a page hear
 * the YouTube player), and the channel's picture turns in the middle. Everything goes still while paused.
 */
function Ring({ art, thumb, active }: { art: string; thumb?: string; active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const disc = useRef<HTMLDivElement>(null)
  const on = useRef(active)
  on.current = active
  const [failed, setFailed] = useState('')
  const src = art && failed !== art ? art : thumb || ''

  useEffect(() => {
    const c = canvas.current!
    const ctx = c.getContext('2d')!
    const N = 132
    const bars = Array.from({ length: N }, () => ({ f: 0.8 + Math.random() * 2.6, p: Math.random() * Math.PI * 2 }))
    let raf = 0
    let last = performance.now()
    let level = 0 // 0 still … 1 playing
    let beatAt = -10
    let nextBeat = 0
    let turn = 0
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const t = now / 1000
      const size = c.clientWidth
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (c.width !== Math.round(size * dpr)) c.width = c.height = Math.round(size * dpr)
      level += ((on.current ? 1 : 0) - level) * Math.min(1, dt * 2.5)
      if (on.current && t >= nextBeat) {
        beatAt = t
        const bpm = 116 + Math.random() * 12
        nextBeat = t + (60 / bpm) * (Math.random() < 0.1 ? 0.5 : 1) // now and then a double hit
      }
      const kick = Math.exp(-(t - beatAt) / 0.17) * level

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, size, size)
      const cx = size / 2
      const cy = size / 2
      const R = size * RADIUS

      // Glow that swells on each beat.
      const glow = ctx.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * (1.25 + 0.15 * kick))
      glow.addColorStop(0, `rgba(37,226,204,${0.18 + 0.25 * kick})`)
      glow.addColorStop(1, 'rgba(37,226,204,0)')
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, size, size)

      // Bars: the ones pointing right (the middle of what shows) take the most of the beat.
      const w = ((Math.PI * 2 * R) / N) * 0.5
      ctx.lineCap = 'round'
      ctx.lineWidth = w
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2
        const b = bars[Math.min(i, N - i)] // mirrored above and below
        const wave = 0.5 + 0.5 * Math.sin(t * b.f * 2.2 + b.p)
        const bass = Math.max(0, Math.cos(a)) ** 2
        const v = level * (0.12 + 0.38 * wave * (0.6 + 0.4 * Math.sin(t * 0.9 + i * 0.21))) + kick * (0.25 + 0.75 * bass)
        const r0 = R + size * 0.025
        const r1 = r0 + size * (0.006 + 0.11 * v)
        const mix = 0.5 + 0.5 * Math.sin(a + t * 0.3)
        ctx.strokeStyle = `rgba(${Math.round(37 + 87 * mix)},${Math.round(226 - 118 * mix)},${Math.round(204 + 51 * mix)},${0.55 + 0.45 * v})`
        ctx.beginPath()
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
        ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
        ctx.stroke()
      }

      // The ring itself.
      ctx.lineWidth = 3 + 7 * kick
      const ring = ctx.createLinearGradient(cx, cy - R, cx, cy + R)
      ring.addColorStop(0, '#25e2cc')
      ring.addColorStop(1, '#7c6cff')
      ctx.strokeStyle = ring
      ctx.beginPath()
      ctx.arc(cx, cy, R + size * 0.012, 0, Math.PI * 2)
      ctx.stroke()

      // The picture turns (one turn in 24 s) and gives a little on each beat.
      turn += dt * ((Math.PI * 2) / 24) * level
      if (disc.current) disc.current.style.transform = `rotate(${turn}rad) scale(${1 + 0.03 * kick})`
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1/2"
      style={{ width: RING, height: RING, left: `calc(${RING} / -2)`, transform: 'translateY(-50%)' }}
    >
      <canvas ref={canvas} className="absolute inset-0 size-full" />
      <div
        ref={disc}
        className="absolute overflow-hidden rounded-full bg-white/5 shadow-[0_30px_100px_rgba(0,0,0,0.7)] ring-1 ring-white/15"
        style={{ inset: `${(0.5 - RADIUS * 0.94) * 100}%` }}
      >
        {src ? (
          <img key={src} src={src} alt="" onError={() => setFailed(src)} className="vis-in size-full object-cover" />
        ) : (
          <div className="grid size-full place-items-center text-[8vh] font-black tracking-tight text-white/80">
            CNX<span className="text-accent">DJ</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** A thin line from the ring's edge across the screen, filling as the song plays. */
function ProgressLine({ start }: { start: string }) {
  const [p, setP] = useState(() => dj().position())
  useEffect(() => {
    const t = setInterval(() => setP(dj().position()), 250)
    return () => clearInterval(t)
  }, [])
  const share = p.live ? 1 : p.d ? Math.min(1, p.t / p.d) : 0
  return (
    <>
      <div className="absolute top-1/2 right-8 h-[3px] -translate-y-1/2 rounded-full bg-white/12" style={{ left: start }}>
        <div className="relative h-full rounded-full bg-accent transition-[width] duration-300 ease-linear" style={{ width: `${share * 100}%` }}>
          <span className="absolute top-1/2 right-0 size-3 translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-[0_0_18px_4px_rgba(37,226,204,0.7)]" />
        </div>
      </div>
      <p className="absolute top-1/2 right-8 mt-4 text-sm font-semibold tabular-nums opacity-70">
        {p.live ? 'LIVE' : `${fmt(p.t)} / ${p.d ? fmt(p.d) : '–'}`}
      </p>
    </>
  )
}

/** Top right: how many songs, how long, and the next five. */
function QueueCard({ queue }: { queue: QueueItem[] }) {
  const total = queue.reduce((sum, i) => sum + (i.seconds || 0), 0)
  return (
    <GlassCard live className="absolute top-8 right-8 w-[400px] p-5">
      <div className="flex items-end gap-4">
        <span key={queue.length} className="vis-pop text-6xl leading-none font-black tabular-nums">
          {queue.length}
        </span>
        <span className="pb-1 leading-tight">
          <span className="block text-[11px] font-semibold tracking-[0.18em] uppercase opacity-60">Up next</span>
          <span className="block text-base font-semibold">
            {queue.length === 1 ? '1 song' : `${queue.length} songs`}
            <span className="opacity-60"> · {fmt(total)}</span>
          </span>
        </span>
      </div>
      <ol className="mt-4 flex flex-col gap-2.5">
        {queue.slice(0, 5).map((i, n) => (
          <li key={i.id} className="vis-rise flex items-center gap-3" style={{ animationDelay: `${n * 60}ms` }}>
            <span className="w-4 text-right text-xs font-bold tabular-nums opacity-50">{n + 1}</span>
            <img src={i.thumb} alt="" className="h-9 w-16 shrink-0 rounded-md bg-white/10 object-cover" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{i.title}</span>
              <span className="block truncate text-xs opacity-60">
                {i.requester}
                {i.time ? ` · ${i.time}` : ''} · {fmt(i.seconds)}
              </span>
            </span>
          </li>
        ))}
        {!queue.length && <li className="text-sm opacity-60">Nothing queued — request a song with the form.</li>}
        {queue.length > 5 && <li className="pl-7 text-xs font-semibold opacity-50">+ {queue.length - 5} more</li>}
      </ol>
    </GlassCard>
  )
}

export function App() {
  const snap = useSnapshot()
  useArrivals(snap)
  useMessages()
  const [muted, setMuted] = useState(false)
  const playing = snap.playing
  const art = useChannelArt(playing?.videoId)

  // Keep the mute when a new video loads.
  useEffect(() => dj().setMuted(muted), [muted, playing?.key])

  // Text starts a little right of the half-circle; the line starts at the ring's edge.
  const textLeft = `calc(${RING} / 2 + 4vw)`
  const lineStart = `calc(${RING} * ${RADIUS + 0.03})`

  return (
    <div className="dark relative isolate h-screen w-screen overflow-hidden font-sans text-white antialiased">
      <Background />
      <Ring art={art} thumb={playing?.thumb} active={!!playing && !snap.paused} />

      <div className="absolute top-8 left-8 text-3xl font-black tracking-tight">
        CNX<span className="ml-1 text-accent">DJ</span>
      </div>

      <QueueCard queue={snap.queue} />

      {/* What is playing: big type above the line, who and from where below it */}
      <div key={playing?.key ?? playing?.videoId ?? 'none'} className="absolute right-[480px] bottom-1/2 mb-8" style={{ left: textLeft }}>
        <p className="vis-rise text-sm font-bold tracking-[0.3em] text-accent uppercase">
          {snap.paused ? 'Paused' : playing ? 'Now playing' : 'Waiting'}
        </p>
        <p
          className="vis-rise mt-2 line-clamp-3 leading-[0.95] font-black tracking-[-0.03em] [overflow-wrap:anywhere]"
          style={{ fontSize: 'clamp(40px, 5.2vw, 120px)', animationDelay: '80ms' }}
        >
          {playing ? playing.title : 'Nothing playing'}
        </p>
      </div>
      <div key={'sub' + (playing?.key ?? '')} className="absolute top-1/2 right-[200px] mt-12" style={{ left: textLeft }}>
        <p className="vis-rise truncate text-2xl font-semibold opacity-80" style={{ animationDelay: '160ms' }}>
          {playing ? playing.channel : 'Request a song with the form'}
        </p>
        {playing?.by && (
          <p className={`vis-rise mt-1 truncate text-xl font-semibold ${playing.requested ? 'text-accent' : 'opacity-60'}`} style={{ animationDelay: '220ms' }}>
            {playing.by}
          </p>
        )}
      </div>
      {playing && <ProgressLine start={lineStart} />}

      {/* Pause (everywhere), mute (this page) */}
      {snap.started && (
        <div className="vis-rise absolute bottom-8 flex gap-3" style={{ left: textLeft }}>
          <GlassButton
            size="lg"
            aria-label={snap.paused ? 'Play' : 'Pause'}
            icon={<HugeiconsIcon icon={snap.paused ? PlayIcon : PauseIcon} />}
            onClick={() => dj().setPaused(!snap.paused)}
          />
          <GlassButton
            size="lg"
            aria-label={muted ? 'Unmute' : 'Mute'}
            icon={<HugeiconsIcon icon={muted ? VolumeOffIcon : VolumeHighIcon} />}
            onClick={() => setMuted((m) => !m)}
          />
        </div>
      )}

      {/* Start: a click so the browser allows sound */}
      <div
        className={`fixed inset-0 z-20 flex flex-col items-center justify-center gap-5 bg-[#05070b]/70 ${snap.started ? 'vis-gone pointer-events-none' : ''}`}
      >
        <div className="text-6xl font-black tracking-tight">
          CNX<span className="ml-1 text-accent">DJ</span>
        </div>
        <GlassButton
          size="xl"
          disabled={!snap.ready}
          icon={<HugeiconsIcon icon={PlayIcon} />}
          iconPosition="start"
          onClick={() => dj().start()}
        >
          {snap.ready ? 'Start' : 'Loading…'}
        </GlassButton>
        <p className="text-sm opacity-60">Click once so the browser allows sound.</p>
      </div>

      <GlassToaster side="top" align="center" aria-label="Song requests">
        {(item) => {
          const thumb = (item.data as { thumb?: string } | undefined)?.thumb
          return (
            <GlassToast icon={thumb ? <img src={thumb} alt="" className="h-10 w-[71px] shrink-0 rounded-lg object-cover" /> : undefined}>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <GlassToastTitle />
                <GlassToastDescription />
              </div>
            </GlassToast>
          )
        }}
      </GlassToaster>
    </div>
  )
}

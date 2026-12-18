import { useEffect, useRef, useState } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { PauseIcon, PlayIcon, VolumeHighIcon, VolumeOffIcon } from '@hugeicons/core-free-icons'

import { GlassButton, GlassCard } from '@/components/liquid-glass'
import { GlassToast, GlassToastDescription, GlassToastTitle, GlassToaster, toast } from '@/components/liquid-glass/glass-toast'

import { bigThumb, dj, fmt, type QueueItem, type Snapshot } from './dj'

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

/** The thumbnail in the middle of a spinning ring. */
function Disc({ videoId, thumb, paused }: { videoId?: string; thumb?: string; paused: boolean }) {
  const hold = { animationPlayState: paused ? 'paused' : 'running' } as const
  const [src, setSrc] = useState('')
  useEffect(() => setSrc(videoId ? bigThumb(videoId) : ''), [videoId])
  // YouTube has no large thumbnail for some videos: it sends a small grey picture instead.
  const fallback = () => setSrc(thumb || '')
  return (
    <div className="relative aspect-square w-[min(46vh,40vw)]">
      <div className="vis-breathe absolute -inset-[12%] rounded-full" style={{ ...hold, background: 'radial-gradient(closest-side, rgba(37,226,204,0.35), rgba(37,226,204,0))' }} />
      <div
        className="vis-spin absolute -inset-[5%] rounded-full"
        style={{
          ...hold,
          background: 'conic-gradient(from 0deg, rgba(37,226,204,0) 0deg, #25e2cc 110deg, #7c6cff 220deg, rgba(124,108,255,0) 300deg)',
          mask: 'radial-gradient(farthest-side, transparent calc(100% - 6px), #000 calc(100% - 5px))',
          WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 6px), #000 calc(100% - 5px))',
        }}
      />
      <div className="vis-spin-back absolute -inset-[10%] rounded-full border border-dashed border-white/15" style={hold} />
      <div className="absolute inset-0 overflow-hidden rounded-full bg-white/5 shadow-[0_30px_80px_rgba(0,0,0,0.6)] ring-1 ring-white/15">
        {src ? (
          <img
            key={src}
            src={src}
            alt=""
            onError={fallback}
            onLoad={(e) => e.currentTarget.naturalWidth <= 120 && src !== thumb && fallback()}
            className="vis-in size-full object-cover"
          />
        ) : (
          <div className="grid size-full place-items-center text-[min(8vh,7vw)] font-black tracking-tight text-white/80">
            CNX<span className="text-accent">DJ</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** How far into the song, updated twice a second. */
function Progress() {
  const [p, setP] = useState(() => dj().position())
  useEffect(() => {
    const t = setInterval(() => setP(dj().position()), 500)
    return () => clearInterval(t)
  }, [])
  if (p.live) return <p className="mt-4 text-xs font-bold tracking-[0.2em] text-accent">● LIVE</p>
  const share = p.d ? Math.min(1, p.t / p.d) : 0
  return (
    <div className="mt-4">
      <span className="block h-1.5 overflow-hidden rounded-full bg-white/15">
        <span className="block h-full rounded-full bg-accent transition-[width] duration-500 ease-linear" style={{ width: `${share * 100}%` }} />
      </span>
      <p className="mt-1.5 flex justify-between text-xs font-medium tabular-nums opacity-60">
        <span>{fmt(p.t)}</span>
        <span>{p.d ? fmt(p.d) : ''}</span>
      </p>
    </div>
  )
}

export function App() {
  const snap = useSnapshot()
  useArrivals(snap)
  useMessages()
  const [muted, setMuted] = useState(false)
  const playing = snap.playing
  const total = snap.queue.reduce((sum, i) => sum + (i.seconds || 0), 0)

  // Keep the mute when a new video loads.
  useEffect(() => dj().setMuted(muted), [muted, playing?.key])

  return (
    <div className="dark relative isolate h-screen w-screen overflow-hidden font-sans text-white antialiased">
      <Background />

      {/* Top bar: brand, queue length */}
      <header className="absolute inset-x-0 top-0 flex items-start justify-between p-6 sm:p-8">
        <div className="text-3xl font-black tracking-tight">
          CNX<span className="ml-1 text-accent">DJ</span>
        </div>
        <GlassCard live className="flex min-w-44 items-center gap-4 px-5 py-3.5">
          <span key={snap.queue.length} className="vis-pop text-4xl leading-none font-bold tabular-nums">
            {snap.queue.length}
          </span>
          <span className="leading-tight">
            <span className="block text-[11px] font-semibold tracking-[0.18em] uppercase opacity-60">Up next</span>
            <span className="block text-sm font-medium opacity-80">
              {snap.queue.length === 1 ? '1 song' : `${snap.queue.length} songs`}
              {total ? ` · ${fmt(total)}` : ''}
            </span>
          </span>
        </GlassCard>
      </header>

      {/* Centre: the disc, then what is playing */}
      <main className="flex h-full flex-col items-center justify-center gap-[5vh] px-6 pt-10">
        <Disc videoId={playing?.videoId} thumb={playing?.thumb} paused={snap.paused} />
        <GlassCard live className="w-[min(640px,90vw)] px-7 py-5">
          <div key={playing?.key ?? playing?.videoId ?? 'none'} className="vis-rise">
            <p className="text-[11px] font-semibold tracking-[0.2em] uppercase opacity-60">{snap.paused ? 'Paused' : playing ? 'Now playing' : 'Waiting'}</p>
            <p className="mt-1 truncate text-2xl leading-tight font-bold tracking-tight sm:text-3xl">{playing ? playing.title : 'Nothing playing'}</p>
            <p className="truncate text-sm font-medium opacity-60">{playing ? playing.channel : 'Request a song with the form'}</p>
            {playing?.by && (
              <p className={`mt-2 truncate text-sm font-semibold ${playing.requested ? 'text-accent' : 'opacity-70'}`}>{playing.by}</p>
            )}
          </div>
          {playing && <Progress />}
        </GlassCard>
      </main>

      {/* Bottom left: pause (everywhere), mute (this page) */}
      {snap.started && (
        <div className="vis-rise absolute bottom-6 left-6 flex gap-3 sm:bottom-8 sm:left-8">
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

# CNX DJ

Song-request system branded **CNX DJ**. People request songs with a Google Form; a player web app plays them from YouTube.
Everything runs on Google Apps Script because the network (Fortinet) blocks most sites but allows Google domains and YouTube playback.

## Files
- `Code.gs` — all server code, bound to the "CNX DJ" Google Sheet.
- `Index.html` — the player page (YouTube IFrame API), served by `doGet()` as a template; `?view=monitor` serves it as the queue monitor (no video).
- `Player.html` — the player core shared by `Index.html` and `Visualiser.html` (pasted in with `include_`): state, playback, primary/follower sync, polling. Pages define `MONITOR`, `render()`, `msg()` and `ready()`.
- `Visualiser.html` — `?view=visualiser`: a template shell that includes `Player` and `VisualiserApp`, and exposes the core to the app as `window.DJ`.
- `VisualiserApp.html` — BUILT, do not edit: `cd visualiser && npm install && npm run build` writes it from `visualiser/` (React 19 + Tailwind v4 + Liquid Glass UI). Rebuild and commit it after any change in `visualiser/`. Never edit files in `visualiser/src/components/liquid-glass/` (copied verbatim from bilalgursen/liquid-glass, MIT).
- `appsscript.json` — manifest: time zone Europe/London, YouTube Data API v3 advanced service, web app runs as the owner with anonymous access.
- `README.md` — setup and user-facing behaviour. Update it when behaviour changes.

## How changes reach production
There is no build step and no automated deploy. The owner copies files into the Apps Script editor (or uses `clasp push`), then:
- re-runs `setup()` when tabs, columns, triggers or the form change (it is safe to re-run; it reuses the existing form via the `FORM_ID` script property);
- publishes a new web app version (Deploy → Manage deployments → New version) when `Index.html` or player-facing functions change.
Always say which of these an edit needs. The owner often wants full files as plaintext to copy.

## Sheet tabs (column order matters — columns are added only at the end)
- **Requests**: form responses + `Result`, `Matched video`. Headers may keep old question wording ("Song (artist and title)").
- **Queue**: today's queue (`status`: queued, playing, played, skipped, removed, flagged) + `link`, `removedAt` (× / ⚑ time). Also logs form-playlist tracks as played/skipped rows.
- **Playlists**: base playlists/videos/live streams (`kind`: playlist, video, live). Sorted by `lastPlayed` desc; never-played keep sheet order.
- **Cache**: one row per video; `queries` = normalised search phrases joined by ` | `; `plays`, `hits`, `link`, `flagged`.
- **Library**: music videos pulled from **Sources** (channel `@handle` / `/channel/` links or playlist links), newest 500 per source.
- Daily archive tabs named like `Tue 08 Dec`: only rows since the last archive (`ARCHIVED_AT` script property; first run from 2am of the archived day).
- **Play history**: lifetime log of every day tab's plays (`historyRow_`: Date, Added, Requested at HH:mm, title, channel, length, requester, status; removed/flagged rows left out), appended by `archiveDay_`. `rebuildHistory()` (owner-only, run once) trims day tabs to their own day (2am–2am) and rebuilds it.

## Rules the code must keep
- Requests: videos 1:40–15:00, embeddable, not live, not Shorts (vertical player via `player` part with `maxWidth`, or `#shorts`; `/shorts/` links rejected). Region GB.
- Typed requests: Music category only. Order: Cache → Library → YouTube search (`type: video`, 50 results). Most-viewed matching result wins.
- Blocked versions unless the request contains the word: sped up, slowed, reverb, karaoke, cover(s), acoustic, instrumental, remix, nightcore, 8D.
- Links (video or playlist) are added without search, any category. A playlist link becomes a background playlist (Playlists id `form-<playlistId>`, plus `requester`, `added`, `tracks` JSON) of its first 35 playable videos and the active base. It waits for the current playlist track and plays only when the queue is empty. It's removed after its last track (client `removeBase`) or 4 h after the request (`expireFormBases_` in `poll`/`dailyClear`; `getState` hides it). Its tracks are logged to Queue as played/skipped rows (`logBasePlay`) so they appear in Play history. Manual bases and live streams never expire.
- No duplicate videos in the active queue.
- Flagged videos (non-empty `flagged` in Cache) never play: blocked from typed requests, links, playlists, player search, base playlist tracks and `enqueue_`. Unflag by clearing the cell.
- Form description is exactly "Request a song for CNX DJ" — nothing else.
- Form trigger can fire twice or with empty values: `onRequest` reads answers from the sheet row and claims the row ("Processing…") so it is handled once.
- Maintenance functions (`setup`, `dailyClear`, `updateLibrary`, `weekendWork`, `rebuildHistory`) call `ownerOnly_()`; any public function is callable from the player page via `google.script.run`, so keep helpers private (trailing `_`).
- Strings written to sheets go through `textAll_`/`toRow_` (leading apostrophe) so titles are never formulas or numbers.
- Keep the `norm_` accent regex as `\u0300-\u036f` escapes, not literal characters.

## Schedules and quota
- `dailyClear` 2–3am: archive the day, clear Queue/Requests/form responses (`clearRows_` adds a blank row first: Sheets refuses to delete every non-frozen row), re-check stale cache, refresh base titles, update library.
- `weekendWork` hourly (does nothing Mon–Fri): full cache re-check, base titles, re-pull all sources.
- YouTube quota 10,000 units/day: search = 100 (+1 for videos.list); list calls = 1 per 50 IDs. Avoid adding searches.
- YouTube API policy: stored API data must be refreshed or deleted within 30 days (cache re-checks at 25 days; library rows expire at 30).

## Player behaviour
- Requests play first; empty queue falls back to the most recently played base. Requests wait for a playlist track to end, but interrupt live streams and base videos (base videos resume).
- Several player pages can be open. Started pages `poll()` every 5 s (`SESSIONS` script property); the oldest still checking in is the primary, reports what it plays to `NOW`, and the others follow it (same song and position). Skips from other pages/the monitor go through `skipNow` (`SKIP` script property, plus the sheet for requests).
- Monitor (`?view=monitor`): skip, flag, remove, drag to reorder (`moveItem` swaps sheet rows so sheet order = queue order), search box, switch/add/remove bases.
- Request time (`added`, HH:mm) is shown next to the requester as `Name @ HH:mm`.
- Global pause (`setPaused`, `PAUSED` script property, `S.paused`): every page holds its song and videos are only cued; skips/removals wait. Play makes the primary restart the paused song from 0:00 under a new key (`restartCurrent`), so followers reload it.
- Player view (not monitor): search box, pause/play, base list click-to-switch only; no skip, flag, remove or base search (hidden by CSS / `MONITOR` checks). It announces new queue entries with a browser Notification if allowed, else an in-page pop-up. Its ⧉ Pop-out button opens a picture-in-picture window: a canvas, drawn about every 33 ms while open (time-based animations) and text only so the stream isn't tainted, is streamed into a hidden `<video>`. The window shows Now Playing with the requester and time, the queue count and length, and the next 2. A new song fills it for 6 s: slanted teal wipe, pulse, title bounces in, countdown bar, wipe off.
- Monitor: queue rows have ⚑ (flag + remove) and × (remove); Now Playing has a flag button for requests; bases can be added and removed.
- Visualiser: no skip, no base list. Ring half off the left edge with a simulated beat (no real audio access to the YouTube iframe) and the channel's profile picture turning (`getChannelArt`, CacheService 6 h, 2 units uncached). Big title beside it, progress line from the ring's edge, queue card with count, total time and the next 5.
- Accent colour `#25e2cc`.

## Working preferences
- Keep changes minimal; don't add unrequested features. Ask clarifying questions before building.
- Check syntax with `node --check` on a copy of `Code.gs` (rename to `.js`) and on the scripts extracted from `Index.html`, `Player.html` and `Visualiser.html`.

# CNX DJ

Song-request system branded **CNX DJ**. People request songs with a Google Form; a player web app plays them from YouTube.
Everything runs on Google Apps Script because the network (Fortinet) blocks most sites but allows Google domains and YouTube playback.

## Files
- `Code.gs` — all server code, bound to the "CNX DJ" Google Sheet.
- `Index.html` — the player page (YouTube IFrame API), served by `doGet()`.
- `appsscript.json` — manifest: time zone Europe/London, YouTube Data API v3 advanced service, web app runs as the owner with anonymous access.
- `README.md` — setup and user-facing behaviour. Update it when behaviour changes.

## How changes reach production
There is no build step and no automated deploy. The owner copies files into the Apps Script editor (or uses `clasp push`), then:
- re-runs `setup()` when tabs, columns, triggers or the form change (it is safe to re-run; it reuses the existing form via the `FORM_ID` script property);
- publishes a new web app version (Deploy → Manage deployments → New version) when `Index.html` or player-facing functions change.
Always say which of these an edit needs. The owner often wants full files as plaintext to copy.

## Sheet tabs (column order matters — columns are added only at the end)
- **Requests**: form responses + `Result`, `Matched video`. Headers may keep old question wording ("Song (artist and title)").
- **Queue**: today's queue (`status`: queued, playing, played, skipped, removed, flagged) + `link`.
- **Playlists**: base playlists/videos/live streams (`kind`: playlist, video, live). Sorted by `lastPlayed` desc; never-played keep sheet order.
- **Cache**: one row per video; `queries` = normalised search phrases joined by ` | `; `plays`, `hits`, `link`, `flagged`.
- **Library**: music videos pulled from **Sources** (channel `@handle` / `/channel/` links or playlist links), newest 500 per source.
- Daily archive tabs named like `Tue 08 Dec`.

## Rules the code must keep
- Requests: videos 1:40–15:00, embeddable, not live, not Shorts (vertical player via `player` part with `maxWidth`, or `#shorts`; `/shorts/` links rejected). Region GB.
- Typed requests: Music category only. Order: Cache → Library → YouTube search (`type: video`, 50 results). Most-viewed matching result wins.
- Blocked versions unless the request contains the word: sped up, slowed, reverb, karaoke, cover(s), acoustic, instrumental, remix, nightcore, 8D.
- Links (video or playlist) are added without search, any category; playlists add the first 15 playable videos together at the end of the queue.
- No duplicate videos in the active queue.
- Flagged videos (non-empty `flagged` in Cache) never play: blocked from typed requests, links, playlists, player search, base playlist tracks and `enqueue_`. Unflag by clearing the cell.
- Form trigger can fire twice or with empty values: `onRequest` reads answers from the sheet row and claims the row ("Processing…") so it is handled once.
- Maintenance functions (`setup`, `dailyClear`, `updateLibrary`, `weekendWork`) call `ownerOnly_()`; any public function is callable from the player page via `google.script.run`, so keep helpers private (trailing `_`).
- Strings written to sheets go through `textAll_`/`toRow_` (leading apostrophe) so titles are never formulas or numbers.
- Keep the `norm_` accent regex as `\u0300-\u036f` escapes, not literal characters.

## Schedules and quota
- `dailyClear` 2–3am: archive the day, clear Queue/Requests/form responses, re-check stale cache, refresh base titles, update library.
- `weekendWork` hourly (does nothing Mon–Fri): full cache re-check, base titles, re-pull all sources.
- YouTube quota 10,000 units/day: search = 100 (+1 for videos.list); list calls = 1 per 50 IDs. Avoid adding searches.
- YouTube API policy: stored API data must be refreshed or deleted within 30 days (cache re-checks at 25 days; library rows expire at 30).

## Player behaviour
- Requests play first; empty queue falls back to the most recently played base. Requests wait for a playlist track to end, but interrupt live streams and base videos (base videos resume).
- Several player pages can be open; skip/remove sync through the sheet (and a `SKIP` script property for playlist tracks) on a 5-second poll.
- Queue rows have ⚑ (flag + remove) and × (remove). Now Playing has a flag button for requests. Base playlists can't be removed from the player.
- Accent colour `#25e2cc`.

## Working preferences
- Keep changes minimal; don't add unrequested features. Ask clarifying questions before building.
- Check syntax with `node --check` on a copy of `Code.gs` (rename to `.js`) and on the script extracted from `Index.html`.

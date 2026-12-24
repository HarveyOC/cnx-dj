# CNX DJ — setup

Everything runs on your Google account: a Form for requests, a Sheet for the queue, and an Apps Script web app for the player.

## 1. Create the project
1. Create a new Google Sheet called **CNX DJ**.
2. Go to **Extensions → Apps Script**. Name the project **CNX DJ**.
3. Paste `Code.gs` over the default code.
4. Click **+ → HTML** and add four HTML files, each named without `.html`, pasting in the file of the same name: `Index`, `Player`, `Visualiser` and `VisualiserApp`.
5. Open **Project Settings (⚙)** and tick **Show "appsscript.json"**. Then open that file and paste in `appsscript.json`. This turns on the YouTube Data API and sets the time zone to London.

## 2. Run setup
1. In the function dropdown, choose **setup** and click **Run**.
2. Allow access when asked. Because this is your own script on a personal Gmail account, Google will say it is unverified. Click **Advanced → Go to CNX DJ**.
3. Setup creates or updates the following. It's safe to run again after pasting in new code.
   - **Request form**, saved in your Drive, with three fields: *Your name*, *Song title or YouTube link*, and *Artist (optional)*. The form's share link is in the execution log.
   - **Requests**, **Queue** and **Playlists** tabs, plus **Cache**, **Library** and **Sources**.
   - **Default base videos**, added to **Playlists** in the default order. Any video ID that can't be found is skipped and named in the log.
   - **A trigger** that processes each request.
   - **A nightly job** between 2am and 3am that:
     - archives the previous day's requests and play history into a tab such as **Tue 08 Dec**, and adds the plays to the lifetime **Play history** tab;
     - clears the day's requests and queue;
     - refreshes the cache;
     - updates the library.
   - **An hourly weekend job** that only does anything on Saturday and Sunday (see below).

## 3. Deploy the player
1. Go to **Deploy → New deployment → Web app**.
2. Set **Execute as** to Me and **Who has access** to Anyone. Click **Deploy** and copy the URL.
3. Open the URL on the machine that plays the music and click **Start**.
4. Optional: in Google Sites, go to **Insert → Embed → By URL** and paste the web app URL. You can embed the Form link the same way.

When you change the code later:
1. Run **setup** again.
2. Go to **Deploy → Manage deployments → Edit → Version: New version**. The URL stays the same.

## How requests are handled

**YouTube links** are added directly, with no search.
**Every video** must be 1:40–15:00 long, embeddable, not live, and not a Short.

- **Video links:** any category and any version are accepted.
- **Playlist links:** the playlist goes into the background list (**Playlists** tab) instead of the queue, with its first 35 playable videos. Videos that break the rules above are skipped. It becomes the active background at once, after the current background-playlist track (a live stream or base video switches straight away). It still only plays when the request queue is empty. It leaves the list once its last track has played, or 4 hours after the request, whichever comes first. Sending the same playlist again starts it over. Each of its tracks is logged in the day's Play history under the requester's name. This includes links like `watch?v=…&list=…`. Live streams and playlists added by hand on the monitor are never removed automatically.
- **Other sites' links** are rejected.

**Text requests** look for a match in this order, and the first one found is used:
1. **Cache:** the same search was made before. Costs nothing.
2. **Library:** a music video from your Sources that matches the title, and the artist if one was given. Costs nothing.
3. **YouTube search:** videos only, never playlists or channels, in the Music category. Costs 101 units.

**Picking a match:** among results whose title (and artist, if given) match the request, the most-viewed video wins. Music videos are allowed.

**Blocked versions:** these are skipped unless the request itself contains the word:
- sped up and slowed;
- karaoke and covers;
- acoustic and instrumental;
- remix, nightcore, 8D and reverb.

**Shorts:** videos shown in a vertical player, or tagged #shorts, are blocked. So are `youtube.com/shorts/` links.

- **Search:** each search fetches 50 results, for the same cost as 10, so there are more versions to choose from.
- **Player search box:** results follow the same rules, most-viewed first.
- **Search box cooldown:** after a song is added from the player's search box, nobody can add another from any player page for 2 minutes. Every page shows a countdown, and reloading doesn't reset it. Searching still works, and a failed add doesn't start the cooldown. Form requests have no cooldown.

**Cache:** the Cache keeps one row per video.
- **queries:** every search phrase that led to the video.
- **plays:** how many times it has played all the way through. Skips aren't counted.
- **hits:** how many times the cache answered a request for it.
- **link:** a clickable YouTube link, for checking the video. The Library and Queue tabs have one too.

Songs picked from the player's search box are saved too.

The **Result** column in **Requests** shows where each match came from, for example "Queued (cache)".

## Building the library
1. In the **Sources** tab, paste YouTube links in column A. These can be:
   - channel links, using either `youtube.com/@handle` or `youtube.com/channel/…`;
   - playlist links.
2. Use **CNX DJ → Update library now** in the Sheet menu, or wait for the nightly job.

**What gets pulled:** each source contributes up to its newest 500 videos. Only music-category videos of 15 minutes or less are kept.

**Cost:** about 20 units per large channel, re-pulled weekly.

**Clearing:** the Cache and Library were cleared once by setup when these rules changed. Sources were re-pulled after that.

**Artist matching:** a channel source lets the Library match a requested artist to that channel. VEVO channels count as the artist's channel.

**Topic channels as sources:** these usually have no @handle, so use their `/channel/UC…` link. If a Topic channel's uploads can't be listed, its row in Sources will show 0 videos.

## Weekend maintenance
An hourly job runs on Saturday and Sunday only. It works through these steps in order, picking up where it left off each hour:
1. Re-checks every cached video. This costs 1 unit per 50 videos.
2. Refreshes the base playlist titles.
3. Re-pulls every Source. This costs about 2 units per 50 videos.

The nightly refresh still runs every night as well.

## The 30-day rule
YouTube's API policy says stored details like video titles and channel names must be refreshed or deleted within 30 days.
- **Cache:** each night, entries older than 25 days are re-checked. This costs about 1 unit per 50 videos. Videos that were removed, or that are no longer playable, are dropped.
- **Library:** sources are re-pulled weekly. Library rows older than 30 days are deleted.

## Base playlists
- **The list:** the six default videos appear first, in their set order. After that, the list is ordered by most recently played.
- **Playback:** a base video loops. A request interrupts it, and it resumes from the same point afterwards.
  - A base playlist lets its current track finish before a request plays.
  - A live stream is interrupted straight away.
- **Adding more:** use **Search** on the left of the monitor page to add playlists or live streams. On the player page you can only click a base to switch to it.
- **Removing:** use **×** next to it on the monitor page (click twice to confirm), or delete the row in the **Playlists** tab. The player page has no remove button.

## Daily log
Each night's tab (e.g. **Tue 08 Dec**) has the day's **Requests** and its **Play history**. Play history has one row per song, with **Length**, **Requested by**, **Status** (Played, Skipped, Not played, Removed, Removed (wrong version)) and **Removed at**, the time someone removed the song with × or ⚑. Songs from a playlist sent with the form get a row each. A day's tab only holds that day: rows already archived on an earlier night are left out.

**Play history** (its own tab) is the lifetime log: every day's plays, one row each, with the **Date** of the day tab, **Added**, **Requested at** (the request time, e.g. 14:32), title, channel, length, requester and status. Songs removed with × or ⚑ are left out (the day tabs still list them). The nightly archive adds to it.

**Repairing old tabs:** if older day tabs repeat earlier days' rows, run `rebuildHistory` once from the Apps Script editor. Each day tab then keeps only its own day (2am to 2am), and the Play history tab is rebuilt from all of them. It's safe to run again.

## Queue controls
Each song in **Up next** shows who requested it and when (e.g. `Harvey @ 14:32`). On the monitor page each song has two buttons:
- **×** removes the song from the queue.
- **⚑** flags the song as the wrong version and removes it from the queue.

On the monitor, while a request is playing, **⚑ Wrong version** in Now Playing flags the song without skipping it.

**Player page controls:** the player page has the search box, **Pause/Play** and the base list (click to switch). Skipping, flagging, removing songs and adding bases are on the monitor only. The visualiser has no skip and no base list.

**Song added:** the player page announces every song that joins the queue, with its title and who requested it. When you click Start it asks for browser notifications. Browsers usually block these inside Apps Script's page, so a pop-up at the top right of the page is shown instead.

**Pop-out:** the **⧉ Pop-out** button (player page only) opens a small always-on-top picture-in-picture window, which stays visible over other apps. It shows the playing song with its requester and request time, the number of songs queued and their total length, and the next two songs. When a song joins the queue, a teal wipe sweeps across the window and the song bounces in, with its channel and requester; it stays for 6 seconds, then wipes away. Song changes and the next two songs slide in. Click **⧉ Close pop-out** or close the window to end it. It needs a browser with picture-in-picture, such as Chrome or Edge.

**Pause:** **⏸ Pause** on the player, the monitor or the visualiser pauses the song on every page and shows **Paused**. The button then says **▶ Play**. Pressing it plays the paused song again from 0:00. While paused, nothing new starts: a skip moves on to the next song, but that song waits for Play. The pause stays on through page reloads until someone presses Play.

**Flagging:**
- **Where it shows:** the **flagged** column in **Cache** and **Library** gets the date and time, and setup highlights flagged rows in light red.
- **What it does:** a flagged video never plays again. It's blocked from typed requests (the next request for that song does a fresh search), pasted links, playlist links, the player's search box and base playlist tracks.
- **To unflag:** clear the flagged cell.

**Several player pages:** you can have the player open on more than one PC. The page that was started first (and is still open) is the **primary**: it decides what plays. Every other started page follows it within about 5 seconds: the same song, kept within a few seconds of the primary's position. Skipping, removing or choosing a base on any page goes to the primary. If the primary is closed, the next-oldest page takes over after about 20 seconds and carries on from where it is. Reloading a page makes it the newest.

## Queue monitor
Add `?view=monitor` to the web app URL (e.g. `https://script.google.com/macros/s/…/exec?view=monitor`). The monitor plays nothing. It shows what the primary player is playing, and can:
- pause or play everything, skip the current song, and flag it as the wrong version;
- remove or flag songs in **Up next**, and drag them into a new order;
- add songs with the search box (same 2-minute cooldown);
- switch, add and remove base playlists, videos and live streams.

## Visualiser
Add `?view=visualiser` to the web app URL (e.g. `https://script.google.com/macros/s/…/exec?view=visualiser`). It's a full-screen display for a TV or projector:
- **The ring:** a large circle half off the left edge of the screen. The channel's profile picture turns slowly in the middle (the video thumbnail if the channel has none). Bars round the ring pulse to a simulated beat: browsers don't let the page hear the YouTube player, so the beat is generated. The ring goes still while paused. The profile picture costs 2 YouTube quota units per new song, and it's cached for 6 hours.
- **Now playing:** the title in big type beside the ring. Below it are the channel and who requested it, with a progress line running from the ring's edge across the screen.
- **Queue:** a card at the top right with the number of songs up next, their total time and the next 5 songs (with requester and length).
- **Pop-ups:** each song that joins the queue (from the form or a search box) shows a pop-up with its title and requester.
- **Pause:** the pause button next to the mute button pauses every page (see Pause above), and the ring stops spinning.
- **Sound:** it's a player page. Click **Start** once to start it, and it then plays like any other player page. It follows the primary, or becomes the primary if it's the oldest open page. The **speaker button** at the bottom left mutes it.
- **Video:** the YouTube video plays in a small window in the bottom-right corner. YouTube's rules say the player must stay visible while it plays.

The visualiser is built with React and the Liquid Glass UI components (MIT, in `visualiser/src/components/liquid-glass`). The source is in `visualiser/`. `VisualiserApp.html` is the built result, so you only ever paste that file. Changes are made in `visualiser/` and rebuilt with `npm run build`.

## Limits
- **YouTube quota:** 10,000 units a day. Only a real YouTube search is expensive (about 101 units), and cache or library hits cost nothing. Expect fewer than about 95 searches a day.
- **Network:** the player page loads from `script.google.com` and `*.googleusercontent.com`. If it shows a blank page on the network, check that Fortinet allows `script.googleusercontent.com`.
- **No sound:** click the unmute button on the YouTube player once.

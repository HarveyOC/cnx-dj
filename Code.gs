/**
 * CNX DJ — song request queue + player backend (Google Apps Script).
 * Bound to the "CNX DJ" Google Sheet. Run setup() after pasting in new code, then deploy as a web app.
 */

const MAX_SECONDS = 15 * 60;          // 15-minute cap per video
const MIN_SECONDS = 100;              // 1:40 minimum per video
const FORM_PLAYLIST_MAX = 35;         // max videos kept from a playlist link sent with the form
const FORM_PLAYLIST_MS = 4 * 3600 * 1000; // form playlists leave the background list 4 hours after the request
const FORM_PREFIX = 'form-';          // Playlists id prefix for playlists requested with the form
const REGION = 'GB';                  // only return videos playable in the UK
const MUSIC = '10';                   // YouTube "Music" category
const DAY = 864e5;
const STALE_MS = 25 * DAY;            // re-check cached YouTube data before YouTube's 30-day limit
const EXPIRE_MS = 30 * DAY;
const SOURCE_EVERY_MS = 7 * DAY;      // re-pull each library source weekly
const SOURCE_MAX_VIDEOS = 500;        // newest N videos per channel/playlist source
const CACHE_VERSION = '2';            // bump to clear the Cache/Library on the next setup()

const Q_NAME = 'Your name';
const Q_TITLE = 'Song title or YouTube link';
const Q_ARTIST = 'Artist (optional)';
const OLD_Q_SONG = 'Song (artist and title)';

// Default base videos, shown in this order until they've been played.
const SEED_BASES = ['3MOrgUjiigE', 'm2BnK_hf2qg', 'Nt27aBceerl', 'VbTYnJshTas', 'rFZHOHl-L8A', '4xDzrJKXOOY'];

const QUEUE = 'Queue', BASES = 'Playlists', REQUESTS = 'Requests';
const CACHE = 'Cache', LIBRARY = 'Library', SOURCES = 'Sources', HISTORY = 'Play history';
const HEADERS = {
  Queue: ['id', 'videoId', 'title', 'channel', 'seconds', 'thumb', 'requester', 'added', 'status', 'link', 'removedAt'],
  // Form playlists also have requester, added (ms) and tracks (JSON of the videos kept).
  Playlists: ['id', 'kind', 'title', 'channel', 'thumb', 'lastPlayed', 'position', 'requester', 'added', 'tracks'],
  // One row per video. "queries" holds every search phrase that led to it; "plays" counts full plays.
  Cache: ['videoId', 'queries', 'title', 'channel', 'categoryId', 'seconds', 'thumb', 'views', 'plays', 'hits', 'lastUsed', 'checked', 'link', 'flagged'],
  Library: ['videoId', 'title', 'channel', 'channelId', 'seconds', 'thumb', 'views', 'source', 'checked', 'link', 'flagged'],
  Sources: ['url', 'type', 'id', 'name', 'lastPulled', 'videos', 'status'],
  // Lifetime play history: every day tab's plays, added by the nightly archive.
  // Removed songs (× or ⚑) are left out. Rebuilt from the day tabs by rebuildHistory().
  'Play history': ['Date', 'Added', 'Requested at', 'Title', 'Channel', 'Length', 'Requested by', 'Status']
};
const col_ = (sheet, name) => HEADERS[sheet].indexOf(name) + 1;
const SEP = ' | ';

// Words ignored when matching requests against the cache/library.
const NOISE = new Set(['official', 'video', 'music', 'audio', 'lyric', 'lyrics', 'hd', 'hq', '4k', 'remastered',
  'remaster', 'visualizer', 'visualiser', 'mv', 'ft', 'feat', 'featuring', 'the', 'a', 'and', 'of', 'vevo', 'topic', 'version', 'clip']);

// Versions that are never picked unless the request itself contains the word.
const BLOCK = new Set(['sped', 'slowed', 'reverb', 'karaoke', 'cover', 'covers', 'covered', 'acoustic',
  'instrumental', 'instrumentals', 'remix', 'remixes', 'remixed', 'nightcore', '8d']);

const props = PropertiesService.getScriptProperties();

// Player search box: one successful add per 2 minutes across all player pages (form requests have no cooldown).
const ADD_COOLDOWN_MS = 2 * 60 * 1000;
// A started player page that hasn't checked in for this long no longer counts (the next-oldest becomes primary).
const SESSION_MS = 20 * 1000;

/* ------------------------------------------------------------------ */
/* Setup: tabs, request form, default base videos and triggers.        */
/* Safe to run again after updating the code.                          */
/* ------------------------------------------------------------------ */
function setup() {
  ownerOnly_();
  const ss = SpreadsheetApp.getActive();
  props.setProperty('SHEET_ID', ss.getId());

  // One-time clear when the cache format or matching rules change.
  if (props.getProperty('CACHE_VERSION') !== CACHE_VERSION) {
    [CACHE, LIBRARY].forEach(n => { const sh = ss.getSheetByName(n); if (sh) sh.clear(); });
    const src = ss.getSheetByName(SOURCES);
    if (src && src.getLastRow() > 1) src.getRange(2, col_(SOURCES, 'lastPulled'), src.getLastRow() - 1, 1).clearContent();
    props.setProperty('CACHE_VERSION', CACHE_VERSION);
  }

  [QUEUE, BASES, CACHE, LIBRARY, SOURCES].forEach(n => ensureSheet_(n, HEADERS[n]));
  historySheet_();
  [QUEUE, CACHE, LIBRARY].forEach(fillLinks_);
  [CACHE, LIBRARY].forEach(flagHighlight_);
  sheet_(SOURCES).getRange('A1').setNote('Paste YouTube channel links (…/@handle or …/channel/…) or playlist links in this column. ' +
    'Their music videos are pulled into the Library tab overnight, or now via CNX DJ → Update library now.');

  const form = setupForm_(ss);
  seedBases_();

  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onRequest').forSpreadsheet(ss).onFormSubmit().create();
  ScriptApp.newTrigger('dailyClear').timeBased().atHour(2).everyDays(1).create();
  ScriptApp.newTrigger('weekendWork').timeBased().everyHours(1).create();

  Logger.log('Request form link (share this): ' + form.getPublishedUrl());
}

function setupForm_(ss) {
  const id = props.getProperty('FORM_ID');
  const form = id ? FormApp.openById(id) : FormApp.create('CNX DJ – Request a song');
  form.setDescription('Request a song for CNX DJ');
  form.setConfirmationMessage('Thanks! Your request will be added to the CNX DJ queue if a match is found.');

  const items = form.getItems();
  const find = t => items.find(i => i.getTitle() === t);
  if (!find(Q_NAME)) form.addTextItem().setTitle(Q_NAME).setRequired(true);
  const song = find(Q_TITLE) || find(OLD_Q_SONG);
  if (song) song.asTextItem().setTitle(Q_TITLE).setRequired(true);
  else form.addTextItem().setTitle(Q_TITLE).setRequired(true);
  if (!find(Q_ARTIST)) form.addTextItem().setTitle(Q_ARTIST).setRequired(false);

  if (!id) {
    form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
    props.setProperty('FORM_ID', form.getId());
    SpreadsheetApp.flush();
    const sh = ss.getSheets().find(s => s.getFormUrl() && s.getName() !== REQUESTS);
    if (sh) {
      sh.setName(REQUESTS);
      sh.getRange(1, form.getItems().length + 2, 1, 2).setValues([['Result', 'Matched video']]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  }
  return form;
}

function seedBases_() {
  if (sheet_(BASES).getLastRow() > 1) return;
  const res = YouTube.Videos.list('snippet', { id: SEED_BASES.join(',') });
  const byId = {};
  (res.items || []).forEach(v => { byId[v.id] = v; });
  const rows = [];
  SEED_BASES.forEach(id => {
    const v = byId[id];
    if (!v) { Logger.log('Default base video not found, skipped: ' + id); return; }
    rows.push([id, v.snippet.liveBroadcastContent === 'none' ? 'video' : 'live',
      v.snippet.title, v.snippet.channelTitle, thumb_(v.snippet), 0, 0].map(textAll_));
  });
  if (rows.length) sheet_(BASES).getRange(2, 1, rows.length, rows[0].length).setValues(rows);
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('CNX DJ').addItem('Update library now', 'updateLibrary').addToUi();
}

/* ------------------------------------------------------------------ */
/* Form submission                                                     */
/* ------------------------------------------------------------------ */
function onRequest(e) {
  const sh = e.range.getSheet();
  const row = e.range.getRow();
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const c1 = headers.indexOf('Result') + 1, c2 = headers.indexOf('Matched video') + 1;

  // Google sometimes fires this trigger twice for one submission, or again for an old row, with empty values.
  // So read the answers from the sheet row itself (falling back to the event), and skip rows already handled.
  const cells = sh.getRange(row, 1, 1, headers.length).getValues()[0];
  const ev = e.namedValues || {};
  const nv = {};
  headers.forEach((h, i) => { if (h) nv[h] = [String(cells[i] || '') || String((ev[h] || [''])[0] || '')]; });

  const val = k => (k ? String((nv[k] || [''])[0] || '').trim() : '');
  const keys = Object.keys(nv);
  // Column headers can keep an old question's wording (e.g. "Song (artist and title)"), so match the exact
  // question names first, then looser patterns, and use the first column that actually has a value.
  const pick = (exact, re, not) => {
    const ks = keys.filter(k => exact.includes(k))
      .concat(keys.filter(k => !exact.includes(k) && re.test(k) && !(not && not.test(k))));
    for (const k of ks) { const v = val(k); if (v) return v; }
    return '';
  };
  const text = pick([Q_TITLE, OLD_Q_SONG], /title|link|song/i, /^artist|^result|^matched/i).slice(0, 300);
  const artist = pick([Q_ARTIST], /^artist/i).slice(0, 100);
  const name = pick([Q_NAME], /name/i).slice(0, 60) || 'Anonymous';
  if (!text) return; // an empty duplicate trigger, not a real request

  // Claim the row so a duplicate trigger for the same submission does nothing.
  const claimed = withLock_(() => {
    if (c1 && String(sh.getRange(row, c1).getValue()).trim()) return false;
    if (c1) sh.getRange(row, c1).setValue('Processing…');
    return true;
  });
  if (!claimed) return;

  let out;
  try { out = handleRequest_(text, artist, name); }
  catch (err) { out = { result: 'Error: ' + err.message, title: '' }; }

  if (c1) sh.getRange(row, c1).setValue(out.result);
  if (c2) sh.getRange(row, c2).setValue(textAll_(out.title));
}

function handleRequest_(text, artist, name) {
  if (!text) return { result: 'Rejected: empty request', title: '' };
  const link = parseLink_(text);
  if (!link) return queueSearch_(text, artist, name);
  if (link.invalid) return { result: 'Rejected: not a YouTube video or playlist link', title: '' };
  if (link.short) return { result: 'Rejected: Shorts aren\'t allowed', title: '' };

  // Playlist links (including watch?v=…&list=…). "RD…" auto-mixes can't be read by the API.
  if (link.playlistId && !/^RD/.test(link.playlistId)) {
    try { return addFormPlaylist_(link.playlistId, name); }
    catch (err) { if (!link.videoId) return { result: 'Rejected: playlist not found or private', title: '' }; }
  }
  if (!link.videoId) return { result: 'Rejected: this kind of playlist can\'t be read', title: '' };
  return queueLink_(link.videoId, name);
}

/* Pulls a YouTube video/playlist ID out of the text, without any search. */
function parseLink_(s) {
  const yt = s.match(/(?:https?:\/\/)?(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\/\S*/i);
  if (!yt) return /https?:\/\/|www\./i.test(s) ? { invalid: true } : null;
  const url = yt[0];
  if (/\/shorts\//i.test(url)) return { short: true };
  const q = k => (url.match(new RegExp('[?&]' + k + '=([\\w-]+)')) || [])[1];
  let videoId = q('v');
  const playlistId = q('list');
  if (!videoId) {
    const p = url.match(/youtu\.be\/([\w-]{11})|\/(?:live|embed)\/([\w-]{11})/i);
    if (p) videoId = p[1] || p[2];
  }
  return { videoId, playlistId, invalid: !videoId && !playlistId };
}

/* Direct video link: any category and any version, but 1:40–15:00, not live, not a Short. */
function queueLink_(videoId, name) {
  if (flaggedIds_().has(videoId)) return { result: 'Rejected: flagged as the wrong version', title: '' };
  let v = cacheLookup_(r => r.videoId === videoId && +r.checked > Date.now() - STALE_MS);
  let from = 'cache';
  if (!v) {
    v = checkVideos_([videoId], false)[0];
    from = 'link';
    if (!v) return { result: 'Rejected: unavailable, live, a Short, or not 1:40–15:00 long', title: '' };
    cachePut_('', v);
  }
  const r = enqueue_([v], name);
  return { result: r.added ? 'Queued (' + from + ')' : 'Rejected: already in the queue', title: v.title };
}

/* Playlist link: the first 35 playable videos (usual rules) become a background playlist and the active one.
   It plays when the request queue is empty, and is removed once its last track has played or 4 hours after
   the request. Asking for the same playlist again starts it over. */
function addFormPlaylist_(playlistId, name) {
  const flagged = flaggedIds_();
  const picked = [];
  let token, pages = 0, skipped = 0;
  do {
    const res = YouTube.PlaylistItems.list('contentDetails', { playlistId, maxResults: 50, pageToken: token });
    const ids = (res.items || []).map(i => i.contentDetails.videoId).filter(Boolean);
    const ok = {};
    checkVideos_(ids, false).forEach(v => { ok[v.videoId] = v; });
    for (const id of ids) {
      if (picked.length >= FORM_PLAYLIST_MAX) break;
      if (!ok[id] || flagged.has(id) || picked.some(p => p.videoId === id)) { skipped++; continue; }
      picked.push(ok[id]);
    }
    token = res.nextPageToken;
    pages++;
  } while (token && picked.length < FORM_PLAYLIST_MAX && pages < 4);
  if (!picked.length) return { result: 'Rejected: no playable 1:40–15:00 videos in playlist', title: '' };

  const info = (YouTube.Playlists.list('snippet', { id: playlistId }).items || [])[0];
  const title = info ? info.snippet.title : 'Requested playlist';
  const row = {
    id: FORM_PREFIX + playlistId, kind: 'playlist', title, channel: info ? info.snippet.channelTitle : '',
    thumb: info ? thumb_(info.snippet) : picked[0].thumb, lastPlayed: Date.now(), position: 0,
    requester: name, added: Date.now(),
    tracks: JSON.stringify(picked.map(v => ({ videoId: v.videoId, title: v.title, channel: v.channel, thumb: v.thumb, seconds: v.seconds })))
  };
  withLock_(() => {
    const sh = sheet_(BASES);
    const r = rows_(BASES).find(x => x.id === row.id);
    const values = toRow_(BASES, row);
    if (r) sh.getRange(r._row, 1, 1, values.length).setValues([values]);
    else sh.getRange(sh.getLastRow() + 1, 1, 1, values.length).setValues([values]);
  });
  return {
    result: 'Added to background: ' + picked.length + ' songs' + (skipped ? ' (' + skipped + ' skipped)' : ''),
    title
  };
}

const isFormBase_ = r => String(r.id).indexOf(FORM_PREFIX) === 0 && !!r.tracks;
const formTracks_ = r => { try { return JSON.parse(r.tracks); } catch (e) { return []; } };

const formExpired_ = r => isFormBase_(r) && Date.now() - (+r.added || 0) > FORM_PLAYLIST_MS;

/* Deletes form playlists 4 hours after they were requested (getState already hides them). */
function expireFormBases_() {
  const old = rows_(BASES).filter(formExpired_);
  if (!old.length) return;
  withLock_(() => {
    const sh = sheet_(BASES);
    rows_(BASES).filter(r => old.some(o => o.id === r.id)).sort((a, b) => b._row - a._row).forEach(r => {
      if (sh.getMaxRows() - sh.getFrozenRows() > 1) sh.deleteRow(r._row);
      else sh.getRange(r._row, 1, 1, HEADERS[BASES].length).clearContent();
    });
  });
}

/* Primary player: a track from a form playlist finished; it's logged in Queue (so it shows in the day's
   Play history) under the person who requested the playlist. */
function logBasePlay(baseId, videoId, status) {
  const base = rows_(BASES).find(r => r.id === String(baseId));
  if (!base || !isFormBase_(base)) return;
  const v = formTracks_(base).find(t => t.videoId === String(videoId));
  if (!v) return;
  withLock_(() => {
    const sh = sheet_(QUEUE);
    const row = toRow_(QUEUE, { id: Utilities.getUuid(), videoId: v.videoId, title: v.title, channel: v.channel,
      seconds: v.seconds, thumb: v.thumb, requester: String(base.requester), added: new Date(+base.added || Date.now()),
      status: status === 'skipped' ? 'skipped' : 'played' });
    sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
  });
  if (status !== 'skipped') countPlay_(v);
}

/* Text request: cache → library → YouTube search (Music category only). */
function queueSearch_(title, artist, name) {
  const query = (artist ? artist + ' ' : '') + title;
  const key = norm_(query);
  let v = key ? cacheLookup_(r => !r.flagged && queriesOf_(r).includes(key)) : null, from = 'cache';
  if (!v) { v = localMatch_(title, artist); from = 'library'; }
  if (!v) { v = findSongs_(query, 1, title, artist, flaggedIds_())[0]; from = 'YouTube search'; }
  if (!v) return { result: 'Rejected: no music video (1:40–15:00) found', title: '' };
  if (from !== 'cache' && key) cachePut_(key, v);
  const r = enqueue_([v], name);
  return { result: r.added ? 'Queued (' + from + ')' : 'Rejected: already in the queue', title: v.title };
}

/* Most-viewed matching video in the Library and cached music videos, without using the API. */
function localMatch_(title, artist) {
  const tq = queryTokens_(title), ta = queryTokens_(artist);
  if (!tq.length || (!ta.length && tq.length < 2)) return null; // too vague without an artist
  const wanted = new Set(tokens_(title + ' ' + artist));
  const flagged = flaggedIds_();
  const pool = rows_(LIBRARY).concat(rows_(CACHE).filter(r => String(r.categoryId) === MUSIC))
    .filter(r => !r.flagged && !flagged.has(r.videoId));
  let best = null;
  pool.forEach(r => {
    if (+r.seconds < MIN_SECONDS || blocked_(r, wanted) || matchExtra_(r, tq, ta, false) == null) return;
    if (!best || (+r.views || 0) > (+best.views || 0)) best = r;
  });
  return best ? rowVideo_(best) : null;
}

function queryTokens_(s) {
  const t = tokens_(s), x = t.filter(w => !NOISE.has(w));
  return x.length ? x : t;
}

/* Does the video match the request? Returns the number of extra title words, or null if not a match. */
function matchExtra_(v, tq, ta, loose) {
  const vt = new Set(tokens_(v.title));
  const ct = new Set(tokens_(v.channel).map(t => t.replace(/vevo$/, '')));
  const inAny = t => vt.has(t) || ct.has(t);
  if (ta.length) {
    if (!tq.every(t => vt.has(t)) || !ta.every(inAny)) return null;
  } else if (!tq.every(inAny)) return null;
  const want = new Set(tq.concat(ta));
  const extra = [...vt].filter(t => !want.has(t) && !NOISE.has(t)).length;
  if (!loose && !ta.length && extra > 3) return null;
  return extra;
}

/* True for sped up / slowed / karaoke / cover / acoustic / instrumental / remix versions not asked for. */
function blocked_(v, wanted) {
  const words = tokens_(v.title + ' ' + v.channel);
  return words.some(w => BLOCK.has(w) && !wanted.has(w));
}

/* Runs daily between 2am and 3am (script time zone). */
function dailyClear() {
  ownerOnly_();
  archiveDay_(); // if archiving fails, nothing is cleared, so no data is lost
  const ss = book_();
  [QUEUE, REQUESTS].forEach(n => {
    try { clearRows_(ss.getSheetByName(n)); } catch (err) { console.error(err); }
  });
  const id = props.getProperty('FORM_ID');
  if (id) FormApp.openById(id).deleteAllResponses();

  [expireFormBases_, refreshCache_, refreshBases_, () => updateLibrary(3.5 * 60 * 1000)].forEach(fn => {
    try { fn(); } catch (err) { console.error(err); }
  });
}

/* Deletes every row under the header. Sheets refuses to delete all non-frozen rows, so one blank row is added first. */
function clearRows_(sh) {
  if (!sh) return;
  sh.setFrozenRows(1);
  const last = sh.getLastRow();
  if (last < 2) return;
  if (sh.getMaxRows() <= last) sh.insertRowsAfter(last, 1);
  sh.deleteRows(2, last - 1);
}

const ARCHIVE_LABELS = { played: 'Played', playing: 'Played', skipped: 'Skipped', queued: 'Not played',
  removed: 'Removed', flagged: 'Removed (wrong version)' };
const PLAY_HEADERS = ['Added', 'Title', 'Channel', 'Length', 'Requested by', 'Status', 'Removed at'];
const DAY_TAB = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d\d [A-Z][a-z]{2}( \d{4})?$/; // "Tue 08 Dec", or "Tue 08 Dec 2026"
const DAY_START_MS = 2 * 3600 * 1000; // a day tab covers 2am to 2am (the archive runs just after 2am)

/* Copies the requests and play history since the last archive into a new tab named like "Tue 08 Dec",
   and adds the plays to the lifetime Play history tab. */
function archiveDay_() {
  const ss = book_();
  const tz = Session.getScriptTimeZone();
  const runAt = Date.now();
  const day = new Date(runAt - 12 * 3600 * 1000); // runs ~2am, so this is the previous day
  // Only rows since the last archive, so a tab never repeats an earlier day's rows (even if a clear failed).
  // The first time: from 2am on the day being archived.
  const last = +props.getProperty('ARCHIVED_AT');
  const dayKey = t => Utilities.formatDate(new Date(t - DAY_START_MS), tz, 'yyyy-MM-dd');
  const since = t => !(t instanceof Date) || (last ? +t > last : dayKey(+t) >= Utilities.formatDate(day, tz, 'yyyy-MM-dd'));

  const req = ss.getSheetByName(REQUESTS);
  const reqAll = req && req.getLastRow() > 1
    ? req.getRange(1, 1, req.getLastRow(), req.getLastColumn()).getValues() : [];
  const reqRows = reqAll.length ? [reqAll[0]].concat(reqAll.slice(1).filter(r => since(r[0]))) : [];
  const plays = rows_(QUEUE).filter(r => since(r.added)).map(r => [
    r.added, String(r.title), String(r.channel),
    Math.floor(r.seconds / 60) + ':' + String(r.seconds % 60).padStart(2, '0'),
    String(r.requester), ARCHIVE_LABELS[r.status] || String(r.status), r.removedAt || ''
  ]);
  if (reqRows.length < 2 && !plays.length) { props.setProperty('ARCHIVED_AT', String(runAt)); return; } // a quiet day

  let name = Utilities.formatDate(day, tz, 'EEE dd MMM');
  if (ss.getSheetByName(name)) name += ' ' + Utilities.formatDate(day, tz, 'yyyy');
  const anchor = ss.getSheetByName(SOURCES) || ss.getSheetByName(BASES);
  writeDayTab_(ss.insertSheet(name, anchor ? anchor.getIndex() : ss.getNumSheets()), reqRows, [PLAY_HEADERS].concat(plays));
  appendHistory_(plays.map(r => historyRow_(day, r)).filter(Boolean));
  props.setProperty('ARCHIVED_AT', String(runAt));
}

/* A day tab: the Requests block, then the Play history block (each with its header row). */
function writeDayTab_(sh, reqRows, playRows) {
  const need = reqRows.length + playRows.length + 6;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  let row = 1;
  const title = t => { sh.getRange(row, 1).setValue(t).setFontWeight('bold').setFontSize(12); row++; };
  const block = (rows, emptyText) => {
    if (rows.length < 2) { sh.getRange(row, 1).setValue(emptyText); row += 2; return; }
    sh.getRange(row, 1, rows.length, rows[0].length).setValues(rows.map(r => r.map(textAll_)));
    sh.getRange(row, 1, 1, rows[0].length).setFontWeight('bold');
    row += rows.length + 1;
  };
  title('Requests');
  block(reqRows, 'No requests');
  title('Play history');
  block(playRows, 'Nothing played');
  sh.autoResizeColumns(1, Math.max(7, reqRows.length ? reqRows[0].length : 0));
}

/* The lifetime Play history tab: every day's plays, one row each, oldest first. */
function historySheet_() {
  const ss = book_();
  let sh = ss.getSheetByName(HISTORY);
  if (!sh) {
    const anchor = ss.getSheetByName(SOURCES) || ss.getSheetByName(BASES);
    sh = ss.insertSheet(HISTORY, anchor ? anchor.getIndex() : ss.getNumSheets());
  }
  sh.getRange(1, 1, 1, HEADERS[HISTORY].length).setValues([HEADERS[HISTORY]]).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}

/* A Play history row from a day tab's play row (PLAY_HEADERS order), or null for a removed song. */
function historyRow_(date, r) {
  const [added, title, channel, length, requester, status] = r;
  if (/^Removed/.test(String(status))) return null;
  const at = added instanceof Date ? Utilities.formatDate(added, Session.getScriptTimeZone(), 'HH:mm') : '';
  return [date, added, at, title, channel, length, requester, status];
}

function appendHistory_(rows) {
  if (!rows.length) return;
  const sh = historySheet_();
  const at = sh.getLastRow() + 1;
  if (sh.getMaxRows() < at + rows.length - 1) sh.insertRowsAfter(sh.getMaxRows(), at + rows.length - 1 - sh.getMaxRows());
  sh.getRange(at, 1, rows.length, rows[0].length).setValues(rows.map(r => r.map(textAll_)));
  sh.getRange(at, 1, rows.length, 1).setNumberFormat('ddd dd mmm yyyy');
}

/**
 * One-off repair, run from the editor: day tabs that repeat earlier days' rows keep only their own day
 * (2am to 2am), and the lifetime Play history tab is rebuilt from all day tabs. Safe to run again.
 */
function rebuildHistory() {
  ownerOnly_();
  const ss = book_();
  const tz = Session.getScriptTimeZone();
  const fmt = (d, f) => Utilities.formatDate(d, tz, f);
  const tabs = ss.getSheets().filter(sh => DAY_TAB.test(sh.getName())).map(sh => {
    const name = sh.getName();
    const values = sh.getDataRange().getValues();
    return { sh, name, date: tabDate_(name), req: readBlock_(values, 'Requests'), play: readBlock_(values, 'Play history') };
  });
  const byDay = {};
  tabs.forEach(t => { if (t.date) byDay[fmt(t.date, 'yyyy-MM-dd')] = byDay[fmt(t.date, 'yyyy-MM-dd')] || t; });

  // Each distinct row goes to the tab for its own day, or else stays in the first tab it appears in.
  const assign = kind => {
    const seen = {};
    tabs.forEach(t => {
      t[kind].rows.forEach(o => {
        const key = t[kind].headers.map(h => o[h] instanceof Date ? +o[h] : String(o[h])).join('\u0001');
        if (seen[key]) return;
        seen[key] = true;
        const when = o[kind === 'req' ? t.req.headers[0] : 'Added'];
        const home = when instanceof Date ? byDay[fmt(new Date(+when - DAY_START_MS), 'yyyy-MM-dd')] : null;
        ((home || t)[kind + 'Out'] = (home || t)[kind + 'Out'] || []).push({ o, headers: t[kind].headers });
      });
    });
  };
  assign('req');
  assign('play');

  const history = [];
  tabs.forEach(t => {
    const sorted = list => (list || []).sort((a, b) => time_(a.o) - time_(b.o));
    const table = (list, own) => {
      const headers = own.slice();
      list.forEach(x => x.headers.forEach(h => { if (headers.indexOf(h) < 0) headers.push(h); }));
      return list.length ? [headers].concat(list.map(x => headers.map(h => (h in x.o ? x.o[h] : '')))) : [];
    };
    const req = sorted(t.reqOut), play = sorted(t.playOut);
    const reqHeaders = t.req.headers.length ? t.req.headers : (req[0] ? req[0].headers : []);
    const playTable = play.length ? table(play, PLAY_HEADERS) : [PLAY_HEADERS];
    t.sh.clear();
    writeDayTab_(t.sh, table(req, reqHeaders), playTable);
    playTable.slice(1).forEach(r => {
      const row = historyRow_(t.date || '', PLAY_HEADERS.map(h => r[playTable[0].indexOf(h)] ?? ''));
      if (row) history.push(row);
    });
  });

  history.sort((a, b) => (+a[1] || 0) - (+b[1] || 0));
  clearRows_(historySheet_());
  appendHistory_(history);
  Logger.log('Tidied ' + tabs.length + ' day tabs; Play history has ' + history.length + ' rows.');
}

/* The rows of a block ("Requests" or "Play history") in a day tab, as objects keyed by its header row. */
function readBlock_(values, title) {
  const at = values.findIndex(r => String(r[0]) === title);
  if (at < 0 || at + 1 >= values.length || ['No requests', 'Nothing played'].indexOf(String(values[at + 1][0])) >= 0) {
    return { headers: [], rows: [] };
  }
  const width = values[at + 1].findIndex((v, i) => i > 0 && v === '' && values[at + 1].slice(i).every(x => x === ''));
  const headers = values[at + 1].slice(0, width < 0 ? undefined : width).map(String);
  const rows = [];
  for (let i = at + 2; i < values.length && values[i].some(v => v !== ''); i++) {
    const o = {};
    headers.forEach((h, j) => { o[h] = values[i][j]; });
    rows.push(o);
  }
  return { headers, rows };
}

function time_(o) {
  const d = Object.keys(o).map(k => o[k]).find(v => v instanceof Date);
  return d ? +d : 0;
}

/* The date a day tab is for: its year if the name has one, otherwise the latest year (up to now) whose
   date falls on the named weekday. */
function tabDate_(name) {
  const m = name.match(/^(\w{3}) (\d\d) (\w{3})(?: (\d{4}))?$/);
  if (!m) return null;
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m[3]);
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(m[1]);
  if (month < 0 || wd < 0) return null;
  const now = new Date();
  const years = m[4] ? [+m[4]] : Array.from({ length: 12 }, (_, i) => now.getFullYear() - i);
  for (const y of years) {
    const d = new Date(y, month, +m[2], 12);
    if (d <= now && d.getDay() === wd) return d;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Cache + library maintenance                                         */
/* ------------------------------------------------------------------ */

/* Re-checks cached videos (all, or those older than 25 days); drops ones no longer allowed.
   Play counts and search phrases are kept. */
function refreshCache_(all) {
  const now = Date.now();
  const rows = rows_(CACHE);
  const isStale = r => all === true || !(+r.checked > now - STALE_MS);
  const stale = rows.filter(isStale);
  if (!stale.length) return;
  const fresh = {};
  checkVideos_([...new Set(stale.map(r => r.videoId))], false).forEach(v => { fresh[v.videoId] = v; });
  const keep = rows.filter(r => !isStale(r) || fresh[r.videoId]).map(r =>
    isStale(r) ? Object.assign(r, fresh[r.videoId], { checked: now }) : r);
  writeAll_(CACHE, keep);
}

/* Keeps base playlist/video titles up to date. */
function refreshBases_() {
  const rows = rows_(BASES);
  if (!rows.length) return;
  const info = {};
  const fill = items => (items || []).forEach(i => {
    info[i.id] = { title: i.snippet.title, channel: i.snippet.channelTitle, thumb: thumb_(i.snippet) };
  });
  const vids = rows.filter(r => r.kind !== 'playlist').map(r => r.id);
  const lists = rows.filter(r => r.kind === 'playlist' && !isFormBase_(r)).map(r => r.id);
  for (let i = 0; i < vids.length; i += 50) fill(YouTube.Videos.list('snippet', { id: vids.slice(i, i + 50).join(',') }).items);
  for (let i = 0; i < lists.length; i += 50) fill(YouTube.Playlists.list('snippet', { id: lists.slice(i, i + 50).join(',') }).items);
  rows.forEach(r => { if (info[r.id]) Object.assign(r, info[r.id]); });
  writeAll_(BASES, rows);
}

/* Pulls music videos from the Sources tab into the Library. Also on the CNX DJ menu. */
function updateLibrary(budgetMs, forceSince) {
  ownerOnly_();
  const deadline = Date.now() + (typeof budgetMs === 'number' ? budgetMs : 4.5 * 60 * 1000);
  let complete = true;
  const now = Date.now();
  const sh = sheet_(SOURCES);
  const sources = rows_(SOURCES).filter(s => String(s.url).trim());
  let lib = rows_(LIBRARY);

  for (const s of sources) {
    if (Date.now() > deadline) { complete = false; break; }
    try {
      if (!s.id || !s.type) resolveSource_(s);
      if (+s.lastPulled > (forceSince ? forceSince : now - SOURCE_EVERY_MS)) continue;
      const vids = pullPlaylist_(s.id, SOURCE_MAX_VIDEOS);
      lib = lib.filter(r => r.source !== s.id)
        .concat(vids.map(v => Object.assign(v, { source: s.id, checked: now })));
      Object.assign(s, { lastPulled: now, videos: vids.length, status: 'OK' });
    } catch (err) {
      s.status = 'Error: ' + err.message;
    }
    sh.getRange(s._row, 2, 1, 6).setValues([[s.type || '', s.id || '', s.name || '', s.lastPulled || '',
      s.videos || '', s.status || ''].map(textAll_)]);
  }

  const ids = new Set(sources.map(s => s.id).filter(Boolean));
  const flagged = flaggedIds_();
  writeAll_(LIBRARY, lib.filter(r => ids.has(r.source) && +r.checked > now - EXPIRE_MS)
    .map(r => Object.assign(r, { flagged: r.flagged || (flagged.has(r.videoId) ? 'Wrong version' : '') })));
  return complete;
}

function resolveSource_(s) {
  const url = String(s.url).trim();
  const list = (url.match(/[?&]list=([\w-]+)/) || [])[1];
  if (list) {
    const p = (YouTube.Playlists.list('snippet', { id: list }).items || [])[0];
    if (!p) throw new Error('playlist not found or private');
    Object.assign(s, { type: 'playlist', id: list, name: p.snippet.title });
    return;
  }
  let m, q;
  if ((m = url.match(/\/channel\/(UC[\w-]{22})/))) q = { id: m[1] };
  else if ((m = url.match(/\/(@[^\/?#\s]+)/))) q = { forHandle: decodeURIComponent(m[1]) };
  else if ((m = url.match(/^(@[^\/?#\s]+)$/))) q = { forHandle: m[1] };
  else if ((m = url.match(/\/user\/([^\/?#\s]+)/))) q = { forUsername: m[1] };
  else throw new Error('use a playlist link, or a channel link with /@handle or /channel/');
  const c = (YouTube.Channels.list('snippet,contentDetails', q).items || [])[0];
  if (!c) throw new Error('channel not found');
  // A channel's uploads playlist lists every video it has posted.
  Object.assign(s, { type: 'channel', id: c.contentDetails.relatedPlaylists.uploads, name: c.snippet.title });
}

/* Music-category, playable 1:40–15:00 videos from a playlist (1 unit per 50 videos, twice). */
function pullPlaylist_(playlistId, max) {
  const out = [];
  let token, scanned = 0;
  do {
    const res = YouTube.PlaylistItems.list('contentDetails', { playlistId, maxResults: 50, pageToken: token });
    const ids = (res.items || []).map(i => i.contentDetails.videoId).filter(Boolean);
    scanned += ids.length;
    checkVideos_(ids, true).forEach(v => out.push({
      videoId: v.videoId, title: v.title, channel: v.channel, channelId: v.channelId,
      seconds: v.seconds, thumb: v.thumb, views: v.views
    }));
    token = res.nextPageToken;
  } while (token && scanned < max);
  return out;
}

/* ------------------------------------------------------------------ */
/* Weekend maintenance (hourly trigger; does nothing Mon–Fri)          */
/* 1. re-check every cached video  2. refresh base titles              */
/* 3. re-pull every library source                                     */
/* ------------------------------------------------------------------ */
function weekendWork() {
  ownerOnly_();
  const tz = Session.getScriptTimeZone();
  const dow = +Utilities.formatDate(new Date(), tz, 'u'); // 6 = Sat, 7 = Sun
  if (dow < 6) return;

  const deadline = Date.now() + 5 * 60 * 1000;
  const weekend = Utilities.formatDate(new Date(Date.now() - (dow - 6) * DAY), tz, 'yyyy-MM-dd');
  let st = JSON.parse(props.getProperty('WEEKEND') || '{}');
  if (st.weekend !== weekend) st = { weekend, start: Date.now() };
  const save = () => props.setProperty('WEEKEND', JSON.stringify(st));

  try {
    if (!st.cache) { refreshCache_(true); st.cache = true; save(); }
    if (!st.bases && Date.now() < deadline) { refreshBases_(); st.bases = true; save(); }
    if (!st.library && Date.now() < deadline) {
      st.library = updateLibrary(Math.max(0, deadline - Date.now()), st.start);
    }
  } finally {
    save();
  }
}

/* ------------------------------------------------------------------ */
/* Web app                                                             */
/* ------------------------------------------------------------------ */
/* The player page. Add ?view=monitor to the web app URL for the monitor (controls only, no video),
   or ?view=visualiser for the visualiser (a player page with a full-screen now-playing display). */
function doGet(e) {
  const view = String((e && e.parameter && e.parameter.view) || '').toLowerCase();
  if (/^visuali[sz]er$/.test(view)) {
    return HtmlService.createTemplateFromFile('Visualiser').evaluate()
      .setTitle('CNX DJ Visualiser')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  const t = HtmlService.createTemplateFromFile('Index');
  t.monitor = view === 'monitor';
  return t.evaluate()
    .setTitle(t.monitor ? 'CNX DJ Monitor' : 'CNX DJ')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL); // allows embedding in Google Sites
}

/* Pastes another HTML file into a page template: <?!= include_('Player') ?> */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* Called by the player page */
function getState() {
  const tz = Session.getScriptTimeZone();
  const queue = activeQueue_()
    .sort((a, b) => (b.status === 'playing') - (a.status === 'playing'))
    .map(r => ({
      id: r.id, videoId: r.videoId, title: String(r.title), channel: String(r.channel),
      seconds: +r.seconds || 0, thumb: String(r.thumb), requester: String(r.requester),
      time: r.added instanceof Date ? Utilities.formatDate(r.added, tz, 'HH:mm') : ''
    }));
  // Most recently played first; never-played ones keep their sheet order.
  const bases = rows_(BASES).filter(r => !formExpired_(r))
    .sort((a, b) => (+b.lastPlayed || 0) - (+a.lastPlayed || 0))
    .map(r => ({
      id: r.id, kind: String(r.kind), title: String(r.title), channel: String(r.channel),
      thumb: String(r.thumb), position: +r.position || 0,
      form: isFormBase_(r), requester: isFormBase_(r) ? String(r.requester) : '', added: +r.added || 0
    }));
  // What the primary player is playing, with its position now (only while a player page is checking in).
  const now = liveSessions_().length ? JSON.parse(props.getProperty('NOW') || 'null') : null;
  if (now) {
    now.elapsed = now.mode === 'live' ? 0 : now.pos + (now.playing ? (Date.now() - now.at) / 1000 : 0);
    if (now.dur) now.elapsed = Math.min(now.elapsed, now.dur);
  }
  return { queue, bases, activeId: bases.length ? bases[0].id : null, skip: JSON.parse(props.getProperty('SKIP') || 'null'),
    cooldown: cooldownLeft_(), now, paused: props.getProperty('PAUSED') === '1' };
}

/* Started player pages call this every 5 s. The oldest page still checking in is the primary: it decides what
   plays and reports it here, and every other player page follows it. */
function poll(sid, report) {
  sid = String(sid).slice(0, 64);
  expireFormBases_();
  const primary = withLock_(() => {
    const t = Date.now();
    const sessions = {};
    liveSessions_().forEach(x => { sessions[x.sid] = x; });
    sessions[sid] = { sid, since: sessions[sid] ? sessions[sid].since : t, seen: t };
    props.setProperty('SESSIONS', JSON.stringify(Object.keys(sessions).map(k => sessions[k])));
    const first = Object.keys(sessions).map(k => sessions[k]).sort((a, b) => a.since - b.since)[0];
    if (first.sid !== sid) return false;
    if (report) props.setProperty('NOW', JSON.stringify(cleanReport_(report, t)));
    return true;
  });
  return Object.assign(getState(), { primary });
}

function liveSessions_() {
  const t = Date.now();
  return JSON.parse(props.getProperty('SESSIONS') || '[]').filter(x => t - x.seen < SESSION_MS);
}

function cleanReport_(r, at) {
  const s = (v, n) => String(v == null ? '' : v).slice(0, n || 200);
  const thumb = s(r.thumb, 300);
  return {
    key: s(r.key, 120), mode: ['request', 'base', 'single', 'live'].includes(r.mode) ? r.mode : 'idle',
    id: s(r.id, 64), videoId: s(r.videoId, 20), baseId: s(r.baseId, 64), index: +r.index || 0,
    title: s(r.title), channel: s(r.channel), by: s(r.by), thumb: /^https:\/\/i\d?\.ytimg\.com\//.test(thumb) ? thumb : '',
    pos: +r.pos || 0, dur: +r.dur || 0, playing: !!r.playing, at
  };
}

function startItem(id) {
  withLock_(() => {
    const r = rows_(QUEUE).find(x => x.id === id);
    if (r && r.status === 'queued') sheet_(QUEUE).getRange(r._row, col_(QUEUE, 'status')).setValue('playing');
  });
}

/* Removes a song from the queue. Every open player page drops it on its next refresh. */
function removeItem(id) {
  setQueueStatus_(id, 'removed');
  return getState();
}

/* Flags a queued song as the wrong version and removes it from the queue. */
function flagItem(id) {
  const r = setQueueStatus_(id, 'flagged');
  if (r) flagVideo_(r);
  return getState();
}

/* Flags the song playing now (a request) as the wrong version, without skipping it. */
function flagPlaying(id) {
  const r = rows_(QUEUE).find(x => x.id === id);
  if (r) flagVideo_(r);
  return true;
}

/* Visualiser: the profile picture of the channel of a video ('' if none). Cached 6 hours; otherwise 2 quota units. */
function getChannelArt(videoId) {
  videoId = String(videoId);
  if (!/^[\w-]{11}$/.test(videoId)) return '';
  const cache = CacheService.getScriptCache();
  const hit = cache.get('art:' + videoId);
  if (hit !== null) return hit;
  let url = '';
  try {
    const v = (YouTube.Videos.list('snippet', { id: videoId }).items || [])[0];
    if (v) {
      const channelId = v.snippet.channelId;
      const known = cache.get('ch:' + channelId);
      if (known !== null) url = known;
      else {
        const ch = (YouTube.Channels.list('snippet', { id: channelId }).items || [])[0];
        const t = (ch && ch.snippet.thumbnails) || {};
        url = (t.high || t.medium || t.default || {}).url || '';
        cache.put('ch:' + channelId, url, 21600);
      }
    }
  } catch (e) { return ''; } // try again next time
  cache.put('art:' + videoId, url, 21600);
  return url;
}

/* Global pause (player pages, monitor, visualiser): every player page holds its song; play restarts it. */
function setPaused(on) {
  if (on) props.setProperty('PAUSED', '1');
  else props.deleteProperty('PAUSED');
  return getState();
}

/* Skips what the primary player is playing (from a follower page or the monitor). */
function skipNow(key) {
  const now = JSON.parse(props.getProperty('NOW') || 'null');
  if (!now || now.key !== String(key)) return getState(); // it has already moved on
  if (now.mode === 'request') finishItem(now.id, 'skipped');
  props.setProperty('SKIP', JSON.stringify({ id: Utilities.getUuid(), key: now.key }));
  return getState();
}

/* Monitor: moves a queued song to just before another (to the top if that one isn't queued, to the end if
   beforeId is empty). Rows swap places in the sheet, so sheet order stays the queue order. */
function moveItem(id, beforeId) {
  return withLock_(() => {
    const queued = rows_(QUEUE).filter(r => r.status === 'queued');
    const from = queued.findIndex(r => r.id === String(id));
    if (from < 0) return getState();
    const order = queued.slice();
    const item = order.splice(from, 1)[0];
    let to = beforeId ? order.findIndex(r => r.id === String(beforeId)) : order.length;
    if (to < 0) to = 0;
    order.splice(to, 0, item);
    const sh = sheet_(QUEUE);
    order.forEach((r, i) => {
      if (r !== queued[i]) sh.getRange(queued[i]._row, 1, 1, HEADERS[QUEUE].length).setValues([toRow_(QUEUE, r)]);
    });
    return getState();
  });
}

function setQueueStatus_(id, status) {
  return withLock_(() => {
    const r = rows_(QUEUE).find(x => x.id === id);
    if (!r || (r.status !== 'queued' && r.status !== 'playing')) return null;
    sheet_(QUEUE).getRange(r._row, col_(QUEUE, 'status')).setValue(status);
    sheet_(QUEUE).getRange(r._row, col_(QUEUE, 'removedAt')).setValue(new Date()); // manual removal (× or ⚑)
    return r;
  });
}

/* Marks a queue item finished; a full play (not a skip) adds 1 to the song's play count. */
function finishItem(id, status) {
  const item = withLock_(() => {
    const r = rows_(QUEUE).find(x => x.id === id);
    if (!r || (r.status !== 'playing' && r.status !== 'queued')) return null; // already counted
    sheet_(QUEUE).getRange(r._row, col_(QUEUE, 'status')).setValue(status === 'skipped' ? 'skipped' : 'played');
    return r;
  });
  if (item && status !== 'skipped') countPlay_(item);
}

function searchSongs(q) {
  q = String(q).slice(0, 200);
  return findSongs_(q, 6, q, '', flaggedIds_());
}

/* Adds a song picked from the player's search; the search phrase is cached against the video.
   Global cooldown: the add time is stored server-side (ADD_AT script property), so reloading the page doesn't reset it.
   The slot is claimed under the lock so two pages can't add at once, and given back if the add fails. */
function addSong(videoId, query) {
  const claimed = withLock_(() => {
    if (cooldownLeft_()) return false;
    props.setProperty('ADD_AT', String(Date.now()));
    return true;
  });
  if (!claimed) return { ok: false, reason: 'a song was added in the last 2 minutes', cooldown: cooldownLeft_() };
  let out = { ok: false };
  try { out = addSong_(videoId, query); }
  finally { if (!out.ok) props.deleteProperty('ADD_AT'); }
  out.cooldown = cooldownLeft_();
  return out;
}

/* Milliseconds left before the player search box can add another song. */
function cooldownLeft_() {
  return Math.max(0, (+props.getProperty('ADD_AT') || 0) + ADD_COOLDOWN_MS - Date.now());
}

function addSong_(videoId, query) {
  if (flaggedIds_().has(String(videoId))) return { ok: false, reason: 'flagged as the wrong version' };
  const v = checkVideos_([String(videoId)], true)[0];
  if (!v) return { ok: false, reason: 'not an allowed music video' };
  cachePut_(norm_(query), v);
  const r = enqueue_([v], 'DJ');
  return r.added ? { ok: true } : { ok: false, reason: 'already in the queue' };
}

function searchBases(q, kind) {
  const opts = { q: String(q).slice(0, 200), maxResults: 8, regionCode: REGION };
  if (kind === 'live') { opts.type = 'video'; opts.eventType = 'live'; }
  else opts.type = 'playlist';
  const res = YouTube.Search.list('snippet', opts);
  return (res.items || []).map(i => ({
    id: kind === 'live' ? i.id.videoId : i.id.playlistId,
    kind: kind === 'live' ? 'live' : 'playlist',
    title: decode_(i.snippet.title),
    channel: decode_(i.snippet.channelTitle),
    thumb: thumb_(i.snippet)
  })).filter(b => b.id);
}

function addBase(b) {
  return withLock_(() => {
    const id = String(b.id);
    const existing = rows_(BASES).find(r => r.id === id);
    if (existing) {
      sheet_(BASES).getRange(existing._row, col_(BASES, 'lastPlayed')).setValue(Date.now());
    } else {
      const thumb = /^https:\/\/i\d?\.ytimg\.com\//.test(b.thumb) ? b.thumb : '';
      sheet_(BASES).appendRow([id, b.kind === 'live' ? 'live' : 'playlist',
        String(b.title), String(b.channel), thumb, Date.now(), 0].map(textAll_));
    }
    return getState();
  });
}

/* Monitor: deletes a base playlist, video or live stream. */
function removeBase(id) {
  return withLock_(() => {
    const sh = sheet_(BASES);
    const r = rows_(BASES).find(x => x.id === String(id));
    if (r) {
      if (sh.getMaxRows() - sh.getFrozenRows() > 1) sh.deleteRow(r._row);
      else sh.getRange(r._row, 1, 1, HEADERS[BASES].length).clearContent();
    }
    return getState();
  });
}

function setActiveBase(id) {
  return withLock_(() => {
    const r = rows_(BASES).find(x => x.id === id);
    if (r) sheet_(BASES).getRange(r._row, col_(BASES, 'lastPlayed')).setValue(Date.now());
    return getState();
  });
}

function saveBasePosition(id, position) {
  withLock_(() => {
    const r = rows_(BASES).find(x => x.id === id);
    if (r) sheet_(BASES).getRange(r._row, col_(BASES, 'position')).setValue(+position || 0);
  });
}

function getPlaylistTracks(playlistId) {
  const flagged = flaggedIds_();
  const form = rows_(BASES).find(r => r.id === String(playlistId) && isFormBase_(r));
  if (form) return formTracks_(form).filter(t => !flagged.has(t.videoId)); // the videos kept at request time
  const out = [];
  let token;
  do {
    const res = YouTube.PlaylistItems.list('snippet', { playlistId, maxResults: 50, pageToken: token });
    (res.items || []).forEach(i => {
      const s = i.snippet;
      if (!s.resourceId || !s.resourceId.videoId || /^(Private|Deleted) video$/.test(s.title)) return;
      if (flagged.has(s.resourceId.videoId)) return; // flagged as the wrong version
      out.push({ videoId: s.resourceId.videoId, title: s.title, channel: s.videoOwnerChannelTitle || '', thumb: thumb_(s) });
    });
    token = res.nextPageToken;
  } while (token && out.length < 200);
  return out;
}

/* ------------------------------------------------------------------ */
/* YouTube search + filtering                                          */
/* ------------------------------------------------------------------ */

/* Video-only search (never playlists or channels), Music category. Costs 100 + 1 units.
   Fetches 50 results, drops unwanted versions, and puts the most-viewed match first.
   If nothing matches the title/artist, YouTube's own order is used. */
function findSongs_(query, limit, title, artist, exclude) {
  const res = YouTube.Search.list('id', {
    q: query, type: 'video', videoCategoryId: MUSIC,
    videoEmbeddable: 'true', regionCode: REGION, maxResults: 50
  });
  const ids = (res.items || []).map(i => i.id.videoId).filter(Boolean);
  const tq = queryTokens_(title || query), ta = queryTokens_(artist || '');
  const wanted = new Set(tokens_((title || query) + ' ' + (artist || '')));
  const allowed = checkVideos_(ids, true).filter(v => !blocked_(v, wanted) && !(exclude && exclude.has(v.videoId)));
  const matches = allowed.filter(v => matchExtra_(v, tq, ta, true) != null).sort((a, b) => b.views - a.views);
  const others = allowed.filter(v => !matches.includes(v));
  return matches.concat(others).slice(0, limit);
}

/* Keeps embeddable, non-live, non-Short videos of 1:40–15:00 (optionally Music only). 1 unit per 50 IDs. */
function checkVideos_(ids, musicOnly) {
  const byId = {};
  for (let i = 0; i < ids.length; i += 50) {
    const res = YouTube.Videos.list('snippet,contentDetails,status,statistics,player',
      { id: ids.slice(i, i + 50).join(','), maxWidth: 480 });
    (res.items || []).forEach(v => { byId[v.id] = v; });
  }
  return ids.map(id => byId[id])
    .filter(v => v && v.snippet.liveBroadcastContent === 'none' && v.status.embeddable && !isShort_(v) &&
      (!musicOnly || v.snippet.categoryId === MUSIC))
    .map(v => ({
      videoId: v.id, title: v.snippet.title, channel: v.snippet.channelTitle, channelId: v.snippet.channelId,
      categoryId: v.snippet.categoryId, seconds: isoSeconds_(v.contentDetails.duration), thumb: thumb_(v.snippet),
      views: +((v.statistics || {}).viewCount) || 0
    }))
    .filter(v => v.seconds >= MIN_SECONDS && v.seconds <= MAX_SECONDS);
}

/* Shorts: vertical video (player is taller than wide) or tagged #shorts. */
function isShort_(v) {
  const p = v.player || {};
  if (+p.embedHeight > 0 && +p.embedWidth > 0 && +p.embedHeight > +p.embedWidth) return true;
  const text = [v.snippet.title, v.snippet.description, (v.snippet.tags || []).join(' ')].join(' ');
  return /#shorts?\b/i.test(text);
}

function activeQueue_() {
  return rows_(QUEUE).filter(r => r.status === 'queued' || r.status === 'playing');
}

/* Adds videos to the end of the queue in order, skipping any already queued. */
function enqueue_(videos, requester) {
  return withLock_(() => {
    const seen = new Set(activeQueue_().map(r => r.videoId));
    const flagged = flaggedIds_(); // flagged videos never go in the queue, however they were requested
    const rows = [];
    videos.forEach(v => {
      if (seen.has(v.videoId) || flagged.has(v.videoId)) return;
      seen.add(v.videoId);
      rows.push(toRow_(QUEUE, { id: Utilities.getUuid(), videoId: v.videoId, title: v.title, channel: v.channel,
        seconds: v.seconds, thumb: v.thumb, requester, added: new Date(), status: 'queued' }));
    });
    if (rows.length) {
      const sh = sheet_(QUEUE);
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    }
    return { added: rows.length };
  });
}

/* ------------------------------------------------------------------ */
/* Cache: one row per video                                            */
/* ------------------------------------------------------------------ */
function queriesOf_(r) { return String(r.queries || '').split(SEP).filter(Boolean); }

function cacheLookup_(match) {
  const r = rows_(CACHE).find(match);
  if (!r) return null;
  sheet_(CACHE).getRange(r._row, col_(CACHE, 'hits'), 1, 2).setValues([[(+r.hits || 0) + 1, Date.now()]]);
  return rowVideo_(r);
}

/* Saves a video (once) and links the search phrase to it. */
function cachePut_(key, v) {
  withLock_(() => {
    const sh = sheet_(CACHE), qc = col_(CACHE, 'queries');
    const rows = rows_(CACHE);
    // A phrase points at one video only.
    if (key) rows.forEach(r => {
      const q = queriesOf_(r);
      if (r.videoId !== v.videoId && q.includes(key)) sh.getRange(r._row, qc).setValue(textAll_(q.filter(x => x !== key).join(SEP)));
    });
    const r = rows.find(x => x.videoId === v.videoId);
    const queries = r ? queriesOf_(r) : [];
    if (key && !queries.includes(key)) queries.push(key);
    const o = Object.assign({}, r || {}, v, {
      queries: queries.join(SEP), categoryId: v.categoryId || (r && r.categoryId) || '',
      plays: r ? +r.plays || 0 : 0, hits: r ? (+r.hits || 0) + 1 : 1,
      lastUsed: Date.now(), checked: v.checked || Date.now()
    });
    const row = toRow_(CACHE, o);
    if (r) sh.getRange(r._row, 1, 1, row.length).setValues([row]);
    else sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
  });
}

/* +1 play for the video, adding it to the Cache if it isn't there yet. */
function countPlay_(item) {
  withLock_(() => {
    const sh = sheet_(CACHE);
    const r = rows_(CACHE).find(x => x.videoId === item.videoId);
    if (r) {
      sh.getRange(r._row, col_(CACHE, 'plays')).setValue((+r.plays || 0) + 1);
      return;
    }
    const o = {
      videoId: item.videoId, queries: '', title: String(item.title), channel: String(item.channel), categoryId: '',
      seconds: +item.seconds || 0, thumb: String(item.thumb), views: '', plays: 1, hits: 0,
      lastUsed: Date.now(), checked: Date.now()
    };
    const row = toRow_(CACHE, o);
    sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
  });
}

/* ------------------------------------------------------------------ */
/* Wrong-version flags: a "flagged" cell in the Cache (and Library).   */
/* Flagged videos never play again: not from requests, links,         */
/* playlists, the player's search or base playlists. To unflag,        */
/* clear the cell.                                                     */
/* ------------------------------------------------------------------ */
function flaggedIds_() {
  return new Set(rows_(CACHE).filter(r => r.flagged).map(r => r.videoId));
}

function flagVideo_(item) {
  const label = 'Wrong version · ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd MMM HH:mm');
  withLock_(() => {
    const sh = sheet_(CACHE);
    const r = rows_(CACHE).find(x => x.videoId === item.videoId);
    if (r) {
      sh.getRange(r._row, col_(CACHE, 'flagged')).setValue(label);
    } else {
      const row = toRow_(CACHE, {
        videoId: item.videoId, queries: '', title: String(item.title), channel: String(item.channel), categoryId: '',
        seconds: +item.seconds || 0, thumb: String(item.thumb), views: '', plays: 0, hits: 0,
        lastUsed: Date.now(), checked: Date.now(), flagged: label
      });
      sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]);
    }
    const lib = sheet_(LIBRARY), lc = col_(LIBRARY, 'flagged');
    rows_(LIBRARY).filter(x => x.videoId === item.videoId).forEach(x => lib.getRange(x._row, lc).setValue(label));
  });
}

/* Highlights flagged rows in light red. */
function flagHighlight_(name) {
  const sh = sheet_(name), letter = String.fromCharCode(64 + col_(name, 'flagged'));
  const formula = '=$' + letter + '2<>""';
  const rules = sh.getConditionalFormatRules().filter(rule => {
    const b = rule.getBooleanCondition();
    return !(b && String(b.getCriteriaValues()[0]) === formula);
  });
  rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(formula).setBackground('#f8d7da')
    .setRanges([sh.getRange(2, 1, Math.max(1, sh.getMaxRows() - 1), HEADERS[name].length)]).build());
  sh.setConditionalFormatRules(rules);
}

function rowVideo_(r) {
  return {
    videoId: String(r.videoId), title: String(r.title), channel: String(r.channel),
    categoryId: String(r.categoryId || ''), seconds: +r.seconds || 0, thumb: String(r.thumb),
    views: +r.views || 0, checked: +r.checked || Date.now()
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
/* Blocks player-page visitors from calling maintenance functions through google.script.run.
   Visitors to an "execute as me" web app have no visible email; you (and your triggers) do. */
function ownerOnly_() {
  const me = Session.getEffectiveUser().getEmail();
  if (!me || Session.getActiveUser().getEmail() !== me) throw new Error('Owner only');
}

function book_() {
  const id = props.getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
}

function sheet_(name) { return book_().getSheetByName(name); }

function ensureSheet_(name, headers) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
}

function rows_(name) {
  const values = sheet_(name).getDataRange().getValues();
  const headers = values.shift() || [];
  return values.map((r, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, j) => { o[h] = r[j]; });
    ['id', 'videoId', 'queries', 'source'].forEach(k => { if (k in o) o[k] = String(o[k]); });
    return o;
  });
}

/* Rewrites all data rows of a tab from objects. */
function writeAll_(name, objs) {
  withLock_(() => {
    const sh = sheet_(name), h = HEADERS[name];
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, h.length).clearContent();
    if (objs.length) {
      sh.getRange(2, 1, objs.length, h.length)
        .setValues(objs.map(o => toRow_(name, o)));
    }
  });
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* Builds a sheet row from an object in the tab's column order; "link" is a clickable YouTube URL. */
function toRow_(name, o) {
  return HEADERS[name].map(k => k === 'link'
    ? (o.videoId ? ytUrl_(o.videoId) : '')
    : textAll_(o[k] == null ? '' : o[k]));
}

function ytUrl_(videoId) { return 'https://www.youtube.com/watch?v=' + encodeURIComponent(String(videoId)); }

/* Adds the link to any rows that don't have one yet (e.g. rows from before the column existed). */
function fillLinks_(name) {
  const sh = sheet_(name), c = col_(name, 'link'), rows = rows_(name);
  if (!rows.length) return;
  sh.getRange(2, c, rows.length, 1).setValues(rows.map(r => [r.videoId ? ytUrl_(r.videoId) : '']));
}

/* Leading apostrophe makes Sheets store a string as plain text (never a formula or number). */
function textAll_(v) { return typeof v === 'string' && v !== '' ? "'" + v : v; }

/* Stops text like "=..." from being read as a formula when copied. */
function text_(v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }

function norm_(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function tokens_(s) { return norm_(s).split(' ').filter(Boolean); }

function thumb_(snippet) {
  const t = snippet.thumbnails || {};
  return (t.medium || t.default || {}).url || '';
}

function isoSeconds_(d) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

function decode_(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

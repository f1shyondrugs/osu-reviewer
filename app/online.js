// Main process: optional online extras with a local cache.
//  - beatmap covers from assets.ppy.sh (served to the pages as reviewer://cover/<setId>/<kind>)
//  - beatmap-set info (star ratings, status) from the public beatmap-set page on osu.ppy.sh
//  - local backgrounds captured from tosu for the map you are playing (reviewer://bg/<md5>), work offline
// Everything is cached in the user-data folder; failures are cached too, so nothing is requested twice.
'use strict';
const fs = require('fs');
const path = require('path');

const KINDS = new Set(['cover', 'cover@2x', 'card', 'card@2x', 'list', 'list@2x', 'slimcover', 'slimcover@2x']);
const DAY = 24 * 3600 * 1000;
const UA = 'osu-reviewer (https://github.com/f1shyondrugs/osu-reviewer)';

// the profile page carries its data as an HTML attribute
function profilePp(html) {
  const m = /data-initial-data="([^"]*)"/.exec(String(html));
  if (!m) return null;
  const chars = { quot: '"', amp: '&', lt: '<', gt: '>', '#039': "'", '#39': "'" };
  try {
    const d = JSON.parse(m[1].replace(/&(quot|amp|lt|gt|#039|#39);/g, (_x, k) => chars[k]));
    const pp = d.user && d.user.statistics && d.user.statistics.pp;
    return typeof pp === 'number' ? pp : null;
  } catch (e) {
    return null;
  }
}

class Online {
  constructor(opts) {
    this.dir = opts.dir;
    this.log = opts.log || (() => {});
    this.fetch = opts.fetch; // electron net.fetch
    this.enabled = opts.enabled || (() => true);
    this.coverDir = path.join(this.dir, 'covers');
    this.setDir = path.join(this.dir, 'sets');
    fs.mkdirSync(this.coverDir, { recursive: true });
    fs.mkdirSync(this.setDir, { recursive: true });
    this.running = 0;
    this.waiting = [];
    this.inflight = new Map();
    this.setChain = Promise.resolve();
  }

  // at most 4 parallel downloads
  async slot(fn) {
    if (this.running >= 4) await new Promise((r) => this.waiting.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      const next = this.waiting.shift();
      if (next) next();
    }
  }
  once(key, fn) {
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
  missFresh(file, maxAge) {
    try {
      return Date.now() - fs.statSync(file).mtimeMs < maxAge;
    } catch (e) {
      return false;
    }
  }

  async cover(setId, kind) {
    if (!/^\d{1,9}$/.test(String(setId)) || !KINDS.has(kind)) return null;
    const file = path.join(this.coverDir, setId + '-' + kind.replace('@', '_') + '.jpg');
    if (fs.existsSync(file)) return fs.readFileSync(file);
    if (!this.enabled() || this.missFresh(file + '.miss', 7 * DAY)) return null;
    return this.once(file, () =>
      this.slot(async () => {
        try {
          const res = await this.fetch('https://assets.ppy.sh/beatmaps/' + setId + '/covers/' + kind + '.jpg', { headers: { 'User-Agent': UA } });
          const type = res.headers.get('content-type') || '';
          if (res.ok && type.startsWith('image/')) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > 0 && buf.length < 8 * 1024 * 1024) {
              fs.writeFileSync(file, buf);
              return buf;
            }
          }
          fs.writeFileSync(file + '.miss', String(res.status));
        } catch (e) {
          this.log('cover-failed', { setId, kind, msg: String(e && e.message) });
        }
        return null;
      })
    );
  }

  bg(md5) {
    if (!/^[0-9a-f]{32}$/.test(String(md5))) return null;
    for (const [ext, type] of [['jpg', 'image/jpeg'], ['png', 'image/png']]) {
      const f = path.join(this.coverDir, 'bg-' + md5 + '.' + ext);
      if (fs.existsSync(f)) return { buf: fs.readFileSync(f), type };
    }
    return null;
  }
  hasBg(md5) {
    return !!this.bg(md5);
  }
  saveBg(md5, buf, type) {
    if (!/^[0-9a-f]{32}$/.test(String(md5)) || !buf || buf.length < 100 || buf.length > 20 * 1024 * 1024) return false;
    const ext = /png/.test(type) ? 'png' : /jpe?g/.test(type) ? 'jpg' : null;
    if (!ext) return false;
    fs.writeFileSync(path.join(this.coverDir, 'bg-' + md5 + '.' + ext), buf);
    return true;
  }

  // star ratings etc. of a beatmap set (cached; unranked sets are refreshed after 3 days)
  // total pp from the public profile page (never cached: asked only after a play)
  async userPp(userId) {
    if (!this.enabled() || !(userId > 1)) return null;
    const res = await this.fetch('https://osu.ppy.sh/users/' + Math.floor(userId) + '/osu', { headers: { 'User-Agent': UA, Accept: 'text/html' } });
    return res.ok ? profilePp(await res.text()) : null;
  }

  async setInfo(setId) {
    if (!/^\d{1,9}$/.test(String(setId)) || +setId <= 0) return null;
    const file = path.join(this.setDir, setId + '.json');
    let cached = null;
    try {
      cached = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      cached = null;
    }
    const ranked = cached && ['ranked', 'loved', 'approved'].includes(cached.status);
    if (cached && (ranked || Date.now() - cached.fetched < (cached.error ? DAY : 3 * DAY))) return cached.error ? null : cached;
    if (!this.enabled()) return cached && !cached.error ? cached : null;
    return this.once('set' + setId, () => {
      // one page request at a time, with a pause in between (be gentle to osu.ppy.sh)
      const run = this.setChain.then(async () => {
        let info = null;
        try {
          const res = await this.fetch('https://osu.ppy.sh/beatmapsets/' + setId, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
          if (res.ok) {
            const html = await res.text();
            const m = /<script id="json-beatmapset" type="application\/json">\s*([\s\S]*?)\s*<\/script>/.exec(html);
            if (m) {
              const j = JSON.parse(m[1]);
              info = {
                fetched: Date.now(), id: j.id, status: j.status, title: j.title, artist: j.artist, creator: j.creator,
                beatmaps: (j.beatmaps || []).map((b) => ({
                  id: b.id, version: b.version, stars: b.difficulty_rating, checksum: b.checksum, mode: b.mode, length: b.total_length,
                  bpm: b.bpm, cs: b.cs, ar: b.ar, od: b.accuracy, hp: b.drain, maxCombo: b.max_combo,
                })),
              };
            }
          }
          if (!info) info = { fetched: Date.now(), error: 'HTTP ' + res.status };
        } catch (e) {
          info = { fetched: Date.now(), error: String(e && e.message) };
        }
        try {
          fs.writeFileSync(file, JSON.stringify(info));
        } catch (e) {
          /* ignore */
        }
        await new Promise((r) => setTimeout(r, 600));
        return info.error ? null : info;
      });
      this.setChain = run.catch(() => null);
      return run;
    });
  }
}

// Per-replay analysis summaries (computed by the page, stored here so the overview is instant).
class SummaryStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.timer = null;
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d && typeof d === 'object') this.data = d;
    } catch (e) {
      this.data = {};
    }
  }
  all() {
    return this.data;
  }
  put(list) {
    if (!Array.isArray(list)) return 0;
    let n = 0;
    for (const s of list) {
      if (!s || typeof s.id !== 'string' || !/^[0-9a-f]{16}$/.test(s.id)) continue;
      const json = JSON.stringify(s);
      if (json.length > 20000) continue;
      this.data[s.id] = s;
      n++;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 800);
    return n;
  }
  flush() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.data));
    } catch (e) {
      /* ignore */
    }
  }
}

// Where the music and background of each map live (learned from tosu whenever a map is selected in osu!).
// For osu!lazer these are files in the hashed files store; nothing is copied, only paths are remembered.
class MediaIndex {
  constructor(file) {
    this.file = file;
    this.m = {};
    try {
      this.m = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch (e) {
      this.m = {};
    }
    this.timer = null;
  }
  // j: tosu /json/v2 message
  note(md5, j) {
    if (!/^[0-9a-f]{32}$/.test(md5) || !j) return;
    const f = j.files || {};
    const d = j.directPath || {};
    const fo = j.folders || {};
    const songs = typeof fo.songs === 'string' ? fo.songs : '';
    const sub = typeof fo.beatmap === 'string' ? fo.beatmap : '';
    const resolve = (direct, rel) => {
      const p = typeof direct === 'string' && direct ? direct : typeof rel === 'string' ? rel : '';
      if (!p) return '';
      if (path.isAbsolute(p)) return p;
      return songs ? path.join(songs, sub, p) : '';
    };
    const e = { audio: resolve(d.beatmapAudio, f.audio), bg: resolve(d.beatmapBackground, f.background) };
    const old = this.m[md5];
    if (old && old.audio === e.audio && old.bg === e.bg) return;
    this.m[md5] = e;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try {
        fs.writeFileSync(this.file, JSON.stringify(this.m));
      } catch (err) {
        /* ignore */
      }
    }, 2000);
  }
  get(md5, kind) {
    const e = this.m[md5];
    const p = e && e[kind];
    try {
      return p && fs.statSync(p).isFile() ? p : null;
    } catch (err) {
      return null;
    }
  }
}

// content type from the first bytes (lazer's stored files have no extension)
function sniff(buf) {
  const h = buf.subarray(0, 12);
  if (h[0] === 0xff && h[1] === 0xd8) return 'image/jpeg';
  if (h[0] === 0x89 && h[1] === 0x50) return 'image/png';
  if (h.toString('latin1', 0, 4) === 'OggS') return 'audio/ogg';
  if (h.toString('latin1', 0, 4) === 'RIFF') return h.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : 'audio/wav';
  if (h.toString('latin1', 0, 3) === 'ID3' || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (h.toString('latin1', 4, 8) === 'ftyp') return 'audio/mp4';
  if (h.toString('latin1', 0, 4) === 'fLaC') return 'audio/flac';
  return 'application/octet-stream';
}

// serve a file with HTTP range support (needed for seeking in <audio>)
function fileResponse(file, rangeHeader) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(Math.min(12, size));
    fs.readSync(fd, head, 0, head.length, 0);
    const type = sniff(head);
    let a = 0;
    let b = size - 1;
    let partial = false;
    const m = /bytes=(\d*)-(\d*)/.exec(rangeHeader || '');
    if (m && (m[1] || m[2])) {
      partial = true;
      if (m[1]) {
        a = +m[1];
        if (m[2]) b = Math.min(size - 1, +m[2]);
      } else a = Math.max(0, size - +m[2]);
      if (a > b || a >= size) return new Response('', { status: 416, headers: { 'content-range': 'bytes */' + size } });
    }
    const buf = Buffer.alloc(b - a + 1);
    fs.readSync(fd, buf, 0, buf.length, a);
    const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(buf.length), 'cache-control': 'no-cache' };
    if (partial) headers['content-range'] = 'bytes ' + a + '-' + b + '/' + size;
    return new Response(buf, { status: partial ? 206 : 200, headers });
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { Online, SummaryStore, MediaIndex, fileResponse, KINDS, profilePp };

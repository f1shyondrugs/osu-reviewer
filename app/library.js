// Main process: finds replays (.osr) and beatmaps (.osu, by MD5) on disk and watches for new replays.
// osu!lazer keeps everything in its hashed file store (<data>/files/x/xy/<sha256>); osu!stable keeps
// replays in <game>/Data/r and beatmaps in <game>/Songs. Only read access, nothing is ever modified.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('./replay.js');
const { lazerAccuracy } = require('./analysis.js');

const MAX_FILE = 8 * 1024 * 1024;

function readHead(file, n) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(n);
    const got = fs.readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } catch (e) {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (e) {
        /* ignore */
      }
    }
  }
}

// Default osu!lazer data folders per OS (https://osu.ppy.sh/wiki/en/Client/Release_stream/Lazer/File_storage).
// A moved data folder is recorded as "FullPath = ..." in storage.ini inside the default folder.
// OSU_REVIEWER_OSU_DIR overrides everything (custom setups, tests).
function lazerDataDirs() {
  const os = require('os');
  const home = os.homedir();
  const out = [];
  if (process.env.OSU_REVIEWER_OSU_DIR) out.push(process.env.OSU_REVIEWER_OSU_DIR);
  if (process.platform === 'win32') {
    if (process.env.APPDATA) out.push(path.join(process.env.APPDATA, 'osu'));
  } else if (process.platform === 'darwin') {
    out.push(path.join(home, 'Library', 'Application Support', 'osu'));
  } else {
    out.push(path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'osu'));
    // inside a Flatpak XDG_DATA_HOME points into the sandbox: also look at the real ~/.local/share
    if (process.env.XDG_DATA_HOME) out.push(path.join(home, '.local', 'share', 'osu'));
    out.push(path.join(home, '.var', 'app', 'sh.ppy.osu', 'data', 'osu')); // flatpak
  }
  const dirs = [];
  for (const d of out) {
    try {
      const ini = fs.readFileSync(path.join(d, 'storage.ini'), 'utf8');
      const m = /^\s*FullPath\s*=\s*(.+?)\s*$/m.exec(ini);
      if (m) dirs.push(m[1]);
    } catch (e) {
      /* no moved storage */
    }
    dirs.push(d);
  }
  return dirs;
}

function osuMeta(text) {
  const get = (k) => {
    const m = new RegExp('^' + k + ':(.*)$', 'm').exec(text);
    return m ? m[1].trim() : '';
  };
  return {
    title: get('Title'), artist: get('Artist'), version: get('Version'), creator: get('Creator'), mode: parseInt(get('Mode') || '0', 10) || 0,
    setId: parseInt(get('BeatmapSetID'), 10) || 0, beatmapId: parseInt(get('BeatmapID'), 10) || 0,
  };
}

class Library {
  constructor(opts) {
    this.log = (opts && opts.log) || (() => {});
    this.cacheFile = opts && opts.cacheFile;
    this.roots = []; // { dir, kind: 'lazer' | 'stable-replays' | 'stable-songs' }
    this.replays = new Map(); // id -> entry
    this.maps = new Map(); // md5 -> { path, title, artist, version, creator }
    this.seen = new Map(); // path -> { size, mtimeMs, kind }  (kind: 'osr' | 'osu' | 'other')
    this.watchers = [];
    this.platform = (opts && opts.platform) || process.platform;
    this.dirTimes = new Map(); // leaf folder -> mtime when it was last read
    this.pollTimer = null;
    this.polling = false;
    this.scanning = false;
    this.onNew = null;
    this.pending = new Set();
    this.pendingTimer = null;
    this.loadCache();
  }

  loadCache() {
    if (!this.cacheFile) return;
    try {
      const c = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (c && c.v === 3) {
        for (const [p, s] of c.seen || []) this.seen.set(p, s);
        for (const [k, m] of c.maps || []) this.maps.set(k, m);
        for (const e of c.replays || []) this.replays.set(e.id, e);
      }
    } catch (e) {
      /* no cache yet */
    }
  }
  saveCache() {
    if (!this.cacheFile) return;
    try {
      const c = { v: 3, seen: [...this.seen], maps: [...this.maps], replays: [...this.replays.values()] };
      fs.writeFileSync(this.cacheFile, JSON.stringify(c));
    } catch (e) {
      this.log('library-cache-failed', { msg: String(e && e.message) });
    }
  }

  // tosu info: client 'lazer' | 'stable', folders.songs / folders.game
  configure(info) {
    const roots = [];
    const add = (dir, kind) => {
      if (dir && fs.existsSync(dir) && !roots.some((r) => r.dir === dir)) roots.push({ dir, kind });
    };
    if (info && info.client === 'lazer' && info.songs) add(info.songs, 'lazer');
    for (const d of lazerDataDirs()) add(path.join(d, 'files'), 'lazer');
    if (info && info.client === 'stable' && info.game) {
      add(path.join(info.game, 'Data', 'r'), 'stable-replays');
      add(info.songs || path.join(info.game, 'Songs'), 'stable-songs');
    }
    const key = (rs) => rs.map((r) => r.kind + ':' + r.dir).join('|');
    if (key(roots) === key(this.roots)) return false;
    this.roots = roots;
    this.dirTimes.clear();
    this.log('library-roots', { roots });
    this.restartWatch();
    this.scan();
    return true;
  }

  async scan() {
    if (this.scanning) return;
    this.scanning = true;
    const t0 = Date.now();
    let files = 0;
    try {
      for (const root of this.roots) {
        const depth = root.kind === 'lazer' ? 3 : root.kind === 'stable-songs' ? 2 : 1;
        files += await this.walk(root.dir, depth, root.kind);
      }
      this.saveCache();
    } catch (e) {
      this.log('library-scan-failed', { msg: String(e && e.message) });
    }
    this.scanning = false;
    this.log('library-scan', { ms: Date.now() - t0, files, replays: this.replays.size, maps: this.maps.size });
  }

  // fresh: collect replays that were not known before (polling)
  async walk(dir, depth, kind, fresh) {
    let n = 0;
    let ents;
    let dirTime = 0;
    if (depth === 1) {
      try {
        dirTime = (await fs.promises.stat(dir)).mtimeMs;
      } catch (e) {
        return 0;
      }
      if (fresh && this.dirTimes.get(dir) === dirTime) return 0; // nothing added since the last look
    }
    try {
      ents = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      return 0;
    }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth > 1) n += await this.walk(p, depth - 1, kind, fresh);
      } else if (e.isFile()) {
        if (kind === 'stable-songs' && !e.name.toLowerCase().endsWith('.osu')) continue;
        if (kind === 'stable-replays' && !e.name.toLowerCase().endsWith('.osr')) continue;
        n++;
        const before = fresh && this.seen.get(p);
        const k = await this.consider(p, kind);
        if (fresh && k === 'osr' && (!before || before.kind !== 'osr')) fresh.push(p);
      }
    }
    // a folder touched a moment ago may hold a file that is still being written: look again
    if (dirTime && Date.now() - dirTime > 3000) this.dirTimes.set(dir, dirTime);
    return n;
  }

  // Linux has no usable recursive fs.watch (Node emulates it file by file and misses new files in
  // osu!lazer's store), so look for folders that changed instead.
  async poll() {
    if (this.scanning || this.polling) return;
    this.polling = true;
    const fresh = [];
    try {
      for (const root of this.roots) {
        const depth = root.kind === 'lazer' ? 3 : root.kind === 'stable-songs' ? 2 : 1;
        await this.walk(root.dir, depth, root.kind, fresh);
      }
      if (fresh.length) this.saveCache();
      this.announce(fresh);
    } catch (e) {
      this.log('library-poll-failed', { msg: String(e && e.message) });
    }
    this.polling = false;
  }

  announce(paths) {
    const fresh = paths.map((p) => [...this.replays.values()].find((r) => r.path === p)).filter(Boolean);
    fresh.sort((a, b) => b.date - a.date);
    for (const e of fresh) {
      this.log('replay-new', { id: e.id, md5: e.md5, acc: e.acc });
      if (this.onNew) this.onNew(e);
    }
  }

  // classify one file (cached by size + mtime)
  async consider(p, kind) {
    let st;
    try {
      st = await fs.promises.stat(p);
    } catch (e) {
      return null;
    }
    const prev = this.seen.get(p);
    if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) return prev.kind;
    let k = 'other';
    if (st.size > 40 && st.size < MAX_FILE) {
      const head = readHead(p, 1024);
      if (head && R.looksLikeOsr(head)) {
        try {
          const buf = head.length >= 1024 ? fs.readFileSync(p) : head;
          const h = R.readHeader(buf);
          if (h.mode === 0) {
            k = 'osr';
            const id = crypto.createHash('sha1').update(p).digest('hex').slice(0, 16);
            const n = h.n300 + h.n100 + h.n50 + h.nMiss;
            // accuracy and rank exactly as osu!lazer shows them (slider ticks and ends count);
            // the plain 300/100/50 formula is only right for stable replays
            const info = R.readScoreInfo(buf, h);
            this.replays.set(id, {
              id, path: p, mtimeMs: st.mtimeMs, size: st.size, md5: h.beatmapMd5, player: h.player, date: h.timestamp,
              mods: R.modList(h.mods), n300: h.n300, n100: h.n100, n50: h.n50, miss: h.nMiss, combo: h.maxCombo,
              acc: lazerAccuracy(info) || (n ? (300 * h.n300 + 100 * h.n100 + 50 * h.n50) / (300 * n) : 0),
              rank: info && typeof info.rank === 'string' ? info.rank : '',
            });
          }
        } catch (e) {
          k = 'other';
        }
      } else if (head && head.subarray(0, 64).toString('latin1').includes('osu file format')) {
        try {
          const buf = await fs.promises.readFile(p);
          const md5 = crypto.createHash('md5').update(buf).digest('hex');
          const m = osuMeta(buf.toString('utf8'));
          if (m.mode === 0) this.maps.set(md5, Object.assign({ path: p }, m));
          k = 'osu';
        } catch (e) {
          k = 'other';
        }
      }
    }
    this.seen.set(p, { size: st.size, mtimeMs: st.mtimeMs, kind: k });
    return k;
  }

  restartWatch() {
    for (const w of this.watchers) {
      try {
        w.close();
      } catch (e) {
        /* ignore */
      }
    }
    this.watchers = [];
    clearInterval(this.pollTimer);
    if (this.platform === 'linux') {
      this.pollTimer = setInterval(() => this.poll(), 4000);
      if (this.pollTimer.unref) this.pollTimer.unref();
      return;
    }
    for (const root of this.roots) {
      try {
        const w = fs.watch(root.dir, { recursive: true }, (_ev, name) => {
          if (!name) return;
          this.pending.add(JSON.stringify([path.join(root.dir, String(name)), root.kind]));
          clearTimeout(this.pendingTimer);
          this.pendingTimer = setTimeout(() => this.flush(), 1200);
        });
        w.on('error', () => {});
        this.watchers.push(w);
      } catch (e) {
        this.log('library-watch-failed', { dir: root.dir, msg: String(e && e.message) });
      }
    }
  }

  async flush() {
    const items = [...this.pending].map((s) => JSON.parse(s));
    this.pending.clear();
    const fresh = [];
    for (const [p, kind] of items) {
      const before = this.seen.get(p);
      const k = await this.consider(p, kind);
      if (k === 'osr' && (!before || before.kind !== 'osr')) fresh.push(p);
    }
    if (items.length) this.saveCache();
    this.announce(fresh);
  }

  list(limit) {
    const out = [];
    for (const e of this.replays.values()) {
      if (!fs.existsSync(e.path)) continue;
      const m = this.maps.get(e.md5);
      out.push(Object.assign({}, e, {
        path: undefined, title: m ? m.title : '', artist: m ? m.artist : '', version: m ? m.version : '', creator: m ? m.creator : '',
        setId: m ? m.setId || 0 : 0, beatmapId: m ? m.beatmapId || 0 : 0, hasMap: !!m,
      }));
    }
    out.sort((a, b) => b.date - a.date);
    return out.slice(0, limit || 5000);
  }

  latest() {
    return this.list(1)[0] || null;
  }

  readReplay(id) {
    const e = this.replays.get(id);
    if (!e) return null;
    try {
      return fs.readFileSync(e.path);
    } catch (err) {
      return null;
    }
  }

  readMap(md5) {
    const m = this.maps.get(md5);
    if (!m) return null;
    try {
      const buf = fs.readFileSync(m.path);
      if (crypto.createHash('md5').update(buf).digest('hex') !== md5) return null;
      return buf.toString('utf8');
    } catch (e) {
      return null;
    }
  }
}

module.exports = { Library, lazerDataDirs };

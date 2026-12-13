// Main process: finds training maps for the Practice tab.
// Primary source: data/practice-maps.json – a curated list of community-recommended training maps
// (osucatalog style lists, r/osugame + osu! forum spreadsheets), every difficulty measured with the
// features() below (built by tools/build-practice-db.js). If the list has too few fits for a window,
// candidates from a mirror keyword search fill up. Everything is cached in <userData>/practice.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('./parser.js');

const UA = 'osu-reviewer (https://github.com/f1shyondrugs/osu-reviewer)';
const MIRROR = 'https://catboy.best';
const DL_MIRRORS = ['https://catboy.best/d/', 'https://osu.direct/api/d/'];
const DAY = 24 * 3600 * 1000;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// how well a curated difficulty trains each category (f = compact features from practice-maps.json);
// ok() is a hard requirement, fit() ranks inside the category (0..1)
const FIT = {
  jumps: { ok: (f) => f.j >= 0.22, fit: (f) => 0.65 * clamp01(f.j / 0.55) + 0.35 * clamp01((f.jd - 2.5) / 3.5), key: (f) => 'jumps ' + Math.round(f.j * 100) + '%' },
  streams: { ok: (f) => f.sr + 0.6 * f.bu >= 0.12 && f.mr >= 5, fit: (f) => 0.7 * clamp01((f.sr + 0.6 * f.bu) / 0.4) + 0.3 * clamp01((f.mr - 4) / 16), key: (f) => 'streams ' + Math.round(f.sr * 100) + '%' },
  stamina: { ok: (f) => f.sr >= 0.15 && f.ln >= 120, fit: (f) => 0.6 * clamp01(f.sr / 0.45) + 0.4 * clamp01((f.ln - 100) / 200), key: (f) => 'streams ' + Math.round(f.sr * 100) + '% · ' + Math.floor(f.ln / 60) + ':' + String(f.ln % 60).padStart(2, '0') },
  // high OD for its star level, mostly circles, few jumps/streams: clean timing practice
  accuracy: { ok: (f, st) => f.od >= Math.min(8, 3.5 + (st || 4)) && f.j <= 0.45 && f.sr <= 0.3 && f.sl <= 0.6, fit: (f, st) => 0.55 * clamp01((f.od - (2.5 + (st || 4))) / 3) + 0.25 * (1 - f.sl) + 0.2 * clamp01(f.dn / 4), key: (f) => 'OD ' + f.od + ' · circles ' + Math.round((1 - f.sl) * 100) + '%' },
  reading: { ok: (f) => f.ar <= 8.5 && f.dn >= 2, fit: (f) => 0.6 * clamp01((9.3 - f.ar) / 2.5) + 0.4 * clamp01((f.dn - 1.5) / 3), key: (f) => 'AR ' + f.ar + ' · ' + f.dn.toFixed(1) + ' notes/s' },
  // skills only the General tab asks for
  alternating: { ok: (f) => f.j >= 0.18 && f.bpm >= 140 && f.bpm <= 200 && f.sl <= 0.5, fit: (f) => 0.6 * clamp01(f.j / 0.5) + 0.4 * clamp01((f.dn - 2) / 3), key: (f) => f.bpm + ' BPM · jumps ' + Math.round(f.j * 100) + '%' },
  bursts: { ok: (f) => f.bu >= 0.08 && f.sr <= 0.2, fit: (f) => 0.8 * clamp01(f.bu / 0.3) + 0.2 * clamp01((f.bpm - 140) / 80), key: (f) => 'bursts ' + Math.round(f.bu * 100) + '%' },
  speed: { ok: (f) => f.bpm >= 190 && (f.sr + f.bu >= 0.1 || f.j >= 0.2), fit: (f) => 0.5 * clamp01((f.bpm - 180) / 60) + 0.5 * clamp01((f.sr + f.bu + f.j) / 0.6), key: (f) => f.bpm + ' BPM' },
  sliders: { ok: (f) => f.sl >= 0.45, fit: (f) => 0.5 * clamp01((f.sl - 0.35) / 0.4) + 0.5 * clamp01(f.sc / 0.6), key: (f) => 'sliders ' + Math.round(f.sl * 100) + '% · ' + Math.round(f.sc * 100) + '% tricky' },
};
const SRC_NAME = {
  osucatalog: 'osucatalog style list', reddit: 'r/osugame recommendation', 'sheet-jumps': 'community jump sheet', 'sheet-singletap': 'community single-tap sheet',
  'sheet-shortstreams': 'community short-stream sheet', 'sheet-streams': 'community stream sheet', 'sheet-acc-bursts': 'community acc & burst sheet',
  'sheet-bursts': 'community burst sheet', 'sheet-mixed': 'community map sheet', 'sheet-skillset': 'tournament maps by skillset',
};

// what to search for and how to score a map for each training category
const CATS = {
  jumps: { keywords: ['jump', 'jumps', 'aim'], score: (f) => 0.7 * f.jumpShare + 0.3 * Math.min(1, f.jumpVel / 2.2) },
  streams: { keywords: ['stream', 'streams', 'burst', 'tapping'], score: (f) => f.streamShare, ok: (f) => f.streamShare >= 0.05 },
  stamina: { keywords: ['stream', 'marathon', 'deathstream'], score: (f) => f.streamShare * Math.min(1, f.length / 180), ok: (f) => f.streamShare >= 0.05 && f.length >= 100 },
  accuracy: { keywords: ['accuracy', 'rhythm', 'simple'], score: (f) => 0.55 * Math.min(1, f.od / 9) + 0.25 * (1 - f.jumpShare) + 0.2 * (1 - Math.min(1, f.streamShare * 2)) },
  reading: { keywords: ['low ar', 'reading', 'rhythm'], score: (f) => 0.6 * Math.max(0, Math.min(1, (9 - f.ar) / 3)) + 0.4 * Math.min(1, f.density / 4) },
  sliders: { keywords: ['tech', 'slider', 'sliders'], score: (f) => 0.7 * f.sliderShare + 0.3 * Math.min(1, f.sliderComplex) },
};

function features(text) {
  const map = P.parseOsu(text);
  if (map.mode !== 0) return null;
  const bm = P.processBeatmap(map, {});
  const o = bm.objects.filter((x) => x.kind !== 'spinner');
  if (o.length < 30) return null;
  const r = bm.radius;
  const tp = map.timingPoints.find((t) => t.uninherited && t.beatLength > 0);
  const beat = tp ? tp.beatLength : 500;
  let jumps = 0;
  let velSum = 0;
  let distSum = 0;
  let streamNotes = 0;
  let burstNotes = 0;
  let maxRun = 1;
  let run = 1;
  for (let i = 1; i < o.length; i++) {
    const a = o[i - 1];
    const b = o[i];
    const gap = b.time - a.endTime;
    const d = Math.hypot(b.x - a.endX, b.y - a.endY);
    if (d >= 2.5 * r && gap > 60 && gap < 400) {
      jumps++;
      velSum += d / gap;
      distSum += d / r;
    }
    const isStream = a.kind === 'circle' && b.kind === 'circle' && b.time - a.time <= Math.min(140, beat / 3.5) && d < 2.2 * r;
    if (isStream) run++;
    else {
      if (run >= 5) streamNotes += run;
      else if (run >= 3) burstNotes += run;
      maxRun = Math.max(maxRun, run);
      run = 1;
    }
  }
  if (run >= 5) streamNotes += run;
  else if (run >= 3) burstNotes += run;
  maxRun = Math.max(maxRun, run);
  const sliders = o.filter((x) => x.kind === 'slider');
  const complex = sliders.filter((s) => s.spans > 1 || (s.path && s.path.length > 4 * r)).length;
  const length = (bm.lastTime - bm.firstTime) / 1000;
  return {
    jumpShare: jumps / o.length, jumpVel: jumps ? velSum / jumps : 0, streamShare: streamNotes / o.length,
    sliderShare: sliders.length / o.length, sliderComplex: sliders.length ? complex / sliders.length : 0,
    od: map.od, ar: map.ar, cs: map.cs, length, density: o.length / Math.max(1, length), bpm: Math.round(60000 / beat), objects: o.length,
    burstShare: burstNotes / o.length, maxRun, jumpDist: jumps ? distSum / jumps : 0,
  };
}

class Practice {
  constructor(opts) {
    this.dir = path.join(opts.dir, 'practice');
    this.fetch = opts.fetch;
    this.log = opts.log || (() => {});
    this.enabled = opts.enabled || (() => true);
    fs.mkdirSync(path.join(this.dir, 'osu'), { recursive: true });
    fs.mkdirSync(path.join(this.dir, 'search'), { recursive: true });
    this.featFile = path.join(this.dir, 'features.json');
    this.db = null;
    try {
      this.db = JSON.parse(fs.readFileSync(opts.dbFile || path.join(__dirname, 'data', 'practice-maps.json'), 'utf8'));
    } catch (e) {
      this.db = { meta: {}, maps: [] };
    }
    try {
      this.feat = JSON.parse(fs.readFileSync(this.featFile, 'utf8'));
    } catch (e) {
      this.feat = {};
    }
  }

  async getJson(url) {
    const res = await this.fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  // keyword search on the mirror, cached for a day
  async search(keyword) {
    const key = crypto.createHash('sha1').update(keyword).digest('hex').slice(0, 12);
    const file = path.join(this.dir, 'search', key + '.json');
    try {
      const st = fs.statSync(file);
      if (Date.now() - st.mtimeMs < DAY) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      /* not cached */
    }
    const j = await this.getJson(MIRROR + '/api/v2/search?q=' + encodeURIComponent(keyword) + '&m=0&status=1&limit=100');
    const sets = (Array.isArray(j) ? j : []).map((s) => ({
      id: s.id, title: s.title, artist: s.artist, creator: s.creator, status: s.status, plays: s.play_count || 0,
      beatmaps: (s.beatmaps || []).filter((b) => b.mode === 'osu').map((b) => ({
        id: b.id, version: b.version, stars: b.difficulty_rating, checksum: b.checksum, length: b.total_length, plays: b.playcount || 0,
      })),
    }));
    fs.writeFileSync(file, JSON.stringify(sets));
    return sets;
  }

  async featuresFor(b) {
    const k = String(b.id);
    if (this.feat[k] !== undefined) return this.feat[k];
    const file = path.join(this.dir, 'osu', b.id + '.osu');
    let text = null;
    if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8');
    else {
      const res = await this.fetch(MIRROR + '/osu/' + b.id, { headers: { 'User-Agent': UA } });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 4 * 1024 * 1024 || !buf.subarray(0, 64).toString('latin1').includes('osu file format')) return null;
      if (b.checksum && crypto.createHash('md5').update(buf).digest('hex') !== b.checksum) this.log('practice-md5-mismatch', { id: b.id });
      fs.writeFileSync(file, buf);
      text = buf.toString('utf8');
    }
    let f = null;
    try {
      f = features(text);
    } catch (e) {
      f = null;
    }
    this.feat[k] = f;
    return f;
  }

  // curated picks for one category + star window (works offline)
  fromList(c, played, installed) {
    const def = FIT[c.id];
    if (!def) return [];
    const mid = (c.lo + c.hi) / 2;
    const half = Math.max(0.2, (c.hi - c.lo) / 2);
    const cands = [];
    for (const m of this.db.maps || []) {
      if (m.st < c.lo || m.st > c.hi || played.has(m.md5) || !def.ok(m.f, m.st)) continue;
      const fit = def.fit(m.f, m.st);
      const named = m.cat.includes(c.id) ? 0.12 : 0;
      const pop = 0.08 * clamp01(Math.log10(1 + m.pl) / 7);
      const near = 0.1 * (1 - Math.min(1, Math.abs(m.st - mid) / half));
      cands.push({ m, score: fit + named + pop + near + (m.named ? 0.04 : 0) });
    }
    cands.sort((a, b) => b.score - a.score);
    const seenSet = new Set();
    const seenSong = new Set();
    const out = [];
    for (const { m, score } of cands) {
      const song = (m.a + '|' + m.t).toLowerCase().replace(/\s*[([].*?[)\]]\s*/g, '').trim();
      if (seenSet.has(m.s) || seenSong.has(song)) continue;
      seenSet.add(m.s);
      seenSong.add(song);
      out.push({
        setId: m.s, beatmapId: m.b, md5: m.md5, title: m.t, artist: m.a, creator: m.c, version: m.v, stars: m.st, plays: m.pl, length: m.len,
        installed: installed.has(m.md5), fit: Math.round(Math.min(1, score) * 100) / 100, key: def.key(m.f), why: m.src.map((x) => SRC_NAME[x] || x),
        feat: { jumpShare: m.f.j, streamShare: m.f.sr, sliderShare: m.f.sl, ar: m.f.ar, od: m.f.od, cs: m.f.cs, bpm: m.f.bpm, length: m.f.ln, density: m.f.dn, maxRun: m.f.mr },
        curated: true,
      });
      if (out.length >= (c.n || 8) * (1 + (c.offset || 0))) break;
    }
    // "other maps": the next page of picks, wrapping around at the end
    const n = c.n || 8;
    const page = out.slice((c.offset || 0) * n, (c.offset || 0) * n + n);
    return page.length ? page : out.slice(0, n);
  }

  // req: { cats: [{ id, lo, hi, n }], played: [md5], installed: [md5] }
  async build(req) {
    const played = new Set(req.played || []);
    const installed = new Set(req.installed || []);
    const out = {};
    const short = [];
    for (const c of req.cats || []) {
      out[c.id] = this.fromList({ id: c.id, lo: +c.lo, hi: +c.hi, n: c.n || 8, offset: Math.max(0, Math.min(50, c.offset | 0)) }, played, installed);
      if (out[c.id].length < (c.n || 8)) short.push(c);
    }
    // fill up from the mirror only when the curated list has too few fits
    if (!short.length || !this.enabled()) return { ok: true, cats: out, list: this.db.meta || {} };
    const extra = await this.searchMirror(Object.assign({}, req, { cats: short }), played, installed).catch(() => ({}));
    for (const c of short) {
      const have = new Set(out[c.id].map((m) => m.setId));
      for (const m of extra[c.id] || []) {
        if (out[c.id].length >= (c.n || 8)) break;
        if (!have.has(m.setId)) out[c.id].push(Object.assign(m, { key: '', why: ['mirror search'] }));
      }
    }
    return { ok: true, cats: out, list: this.db.meta || {} };
  }

  async searchMirror(req, played, installed) {
    const out = {};
    for (const c of req.cats || []) {
      const def = CATS[c.id];
      if (!def) continue;
      const lo = +c.lo;
      const hi = +c.hi;
      const pool = new Map();
      for (const kw of def.keywords) {
        let sets = [];
        try {
          sets = await this.search(kw);
        } catch (e) {
          this.log('practice-search-failed', { kw, msg: String(e && e.message) });
        }
        for (const s of sets) {
          for (const b of s.beatmaps) {
            if (!(b.stars >= lo && b.stars <= hi) || b.length < 45 || b.length > 420 || played.has(b.checksum)) continue;
            const prev = pool.get(s.id);
            // one difficulty per set: the one closest to the middle of the window
            const mid = (lo + hi) / 2;
            if (!prev || Math.abs(b.stars - mid) < Math.abs(prev.b.stars - mid)) pool.set(s.id, { s, b });
          }
        }
      }
      const cands = [...pool.values()].sort((x, y) => y.s.plays - x.s.plays).slice(0, 20);
      // analyse the candidates, 6 downloads at a time
      const feats = new Array(cands.length).fill(null);
      let next = 0;
      const worker = async () => {
        while (next < cands.length) {
          const k = next++;
          try {
            feats[k] = await this.featuresFor(cands[k].b);
          } catch (e) {
            feats[k] = null;
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      const scored = [];
      for (let k = 0; k < cands.length; k++) {
        const { s, b } = cands[k];
        const f = feats[k];
        if (!f || (def.ok && !def.ok(f))) continue;
        scored.push({
          setId: s.id, beatmapId: b.id, md5: b.checksum, title: s.title, artist: s.artist, creator: s.creator, status: s.status,
          version: b.version, stars: b.stars, plays: s.plays, length: b.length, installed: installed.has(b.checksum),
          feat: f, fit: def.score(f),
        });
      }
      scored.sort((a, b) => b.fit - a.fit);
      // the same song often exists in several sets: keep one
      const seen = new Set();
      out[c.id] = scored.filter((m) => {
        const k = (m.artist + '|' + m.title).toLowerCase().replace(/\s*\(.*?\)\s*/g, '');
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      }).slice(0, c.n || 5);
    }
    try {
      fs.writeFileSync(this.featFile, JSON.stringify(this.feat));
    } catch (e) {
      /* ignore */
    }
    return out;
  }

  // download the .osz from the mirror and hand it to osu! (file association imports it)
  async download(setId) {
    if (!/^\d{1,9}$/.test(String(setId))) return null;
    const file = path.join(this.dir, setId + '.osz');
    if (!fs.existsSync(file)) {
      let last = null;
      for (const base of DL_MIRRORS) {
        try {
          const res = await this.fetch(base + setId, { headers: { 'User-Agent': UA } });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length < 1000 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('not an .osz');
          fs.writeFileSync(file, buf);
          return file;
        } catch (e) {
          last = e;
        }
      }
      throw last || new Error('download failed');
    }
    return file;
  }
}

module.exports = { Practice, features, CATS, FIT };

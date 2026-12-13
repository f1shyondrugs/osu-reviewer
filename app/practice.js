// Main process: finds training maps for the Practice tab.
// Candidates come from a public beatmap mirror (catboy.best, keyword search); every candidate's .osu
// file is analysed locally (jumps, streams, sliders, OD/AR, length) so the picks match the skill that
// needs training – not just the title. Everything is cached in <userData>/practice.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('./parser.js');

const UA = 'osu-reviewer (https://github.com/f1shyondrugs/osu-reviewer)';
const MIRROR = 'https://catboy.best';
const DAY = 24 * 3600 * 1000;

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
  let streamNotes = 0;
  let run = 1;
  for (let i = 1; i < o.length; i++) {
    const a = o[i - 1];
    const b = o[i];
    const gap = b.time - a.endTime;
    const d = Math.hypot(b.x - a.endX, b.y - a.endY);
    if (d >= 2.5 * r && gap > 60 && gap < 400) {
      jumps++;
      velSum += d / gap;
    }
    const isStream = a.kind === 'circle' && b.kind === 'circle' && b.time - a.time <= Math.min(140, beat / 3.5) && d < 2.2 * r;
    if (isStream) run++;
    else {
      if (run >= 5) streamNotes += run;
      run = 1;
    }
  }
  if (run >= 5) streamNotes += run;
  const sliders = o.filter((x) => x.kind === 'slider');
  const complex = sliders.filter((s) => s.spans > 1 || (s.path && s.path.length > 4 * r)).length;
  const length = (bm.lastTime - bm.firstTime) / 1000;
  return {
    jumpShare: jumps / o.length, jumpVel: jumps ? velSum / jumps : 0, streamShare: streamNotes / o.length,
    sliderShare: sliders.length / o.length, sliderComplex: sliders.length ? complex / sliders.length : 0,
    od: map.od, ar: map.ar, cs: map.cs, length, density: o.length / Math.max(1, length), bpm: Math.round(60000 / beat), objects: o.length,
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

  // req: { cats: [{ id, lo, hi, n }], played: [md5], installed: [md5] }
  async build(req) {
    if (!this.enabled()) return { ok: false, error: 'offline' };
    const played = new Set(req.played || []);
    const installed = new Set(req.installed || []);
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
    return { ok: true, cats: out };
  }

  // download the .osz from the mirror and hand it to osu! (file association imports it)
  async download(setId) {
    if (!/^\d{1,9}$/.test(String(setId))) return null;
    const file = path.join(this.dir, setId + '.osz');
    if (!fs.existsSync(file)) {
      const res = await this.fetch(MIRROR + '/d/' + setId, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('not an .osz');
      fs.writeFileSync(file, buf);
    }
    return file;
  }
}

module.exports = { Practice, features, CATS };

#!/usr/bin/env node
// Builds app/data/practice-maps.json: a curated list of training maps for the Practice tab.
//
// Sources (research/sources.json, one entry per recommendation):
//   - osucatalog (osu.maselabs.com/maps): top maps per style (jumps, streams, alt, speed, tech) and star band
//   - community spreadsheets linked on r/osugame and the osu! forum (jumps, single-tap, short streams,
//     streams, accuracy + bursts, mappools sorted by skillset)
//   - map recommendations from r/osugame threads
// Every difficulty of every recommended set is downloaded from the catboy.best mirror and analysed with
// the same feature code the app uses, so each entry carries measured jump/stream/slider/OD/AR values.
//
// usage: node tools/build-practice-db.js <sources.json> <cacheDir> [out.json]
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { features } = require('../app/practice.js');

const UA = 'osu-reviewer (https://github.com/f1shyondrugs/osu-reviewer)';
// metadata from the osu.direct mirror, .osu files alternately from osu.direct and osu.ppy.sh; slow and polite
const META = 'https://osu.direct/api/v2';
const OSU_HOSTS = [(id) => 'https://osu.direct/api/osu/' + id, (id) => 'https://osu.ppy.sh/osu/' + id];
// osu.direct allows 120 requests/min (burst 25/5 s); stay far below: one request per second and host
const GAP = { 'osu.direct': 1000, 'osu.ppy.sh': 1000 };
let banned = false;
const CACHED_ONLY = process.argv.includes('--cached-only'); // analyse only sets whose info is already cached
const [srcFile, cache, outFile = path.join(__dirname, '..', 'app', 'data', 'practice-maps.json')] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!srcFile || !cache) {
  console.error('usage: build-practice-db.js <sources.json> <cacheDir> [out.json]');
  process.exit(2);
}
for (const d of ['b', 's', 'osu']) fs.mkdirSync(path.join(cache, d), { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// per-host throttle: at most one request every GAP ms per host (cached items cost nothing)
const lastHit = {};
async function throttle(url) {
  const host = new URL(url).host;
  const gap = GAP[host] || 1000;
  // reserve the next free slot for this host (safe with several workers)
  const now = Date.now();
  const slot = Math.max(now, (lastHit[host] || 0) + gap);
  lastHit[host] = slot;
  if (slot > now) await sleep(slot - now);
}
async function get(url, kind) {
  for (let i = 0; i < 4; i++) {
    try {
      await throttle(url);
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (res.status === 404) return null;
      if (res.status === 429 && i < 2) {
        // asked to slow down: wait a full rate-limit window, then retry
        await sleep(65000);
        continue;
      }
      if (res.status === 403 || res.status === 429) {
        // never hammer a host that pushes back: stop the whole run
        banned = true;
        throw new Error('HTTP ' + res.status + ' from ' + url + ' – stopping');
      }
      if (res.status >= 500) {
        await sleep(2000 * (i + 1));
        continue;
      }
      if (!res.ok) return null;
      return kind === 'json' ? res.json() : Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (banned) throw e;
      await sleep(1500 * (i + 1));
    }
  }
  return null;
}
async function cached(file, fn) {
  if (fs.existsSync(file)) {
    const t = fs.readFileSync(file, 'utf8');
    return t === 'null' ? null : JSON.parse(t);
  }
  const v = await fn();
  if (v !== undefined) fs.writeFileSync(file, JSON.stringify(v)); // undefined = unsure (e.g. a flaky 404): ask again next run
  return v === undefined ? null : v;
}
async function pool(items, n, fn) {
  let next = 0;
  let done = 0;
  const worker = async (w) => {
    while (next < items.length && !banned) {
      const k = next++;
      await fn(items[k], k, w);
      if (++done % 200 === 0) console.error('  ' + done + '/' + items.length);
    }
  };
  await Promise.all(Array.from({ length: n }, (_, w) => worker(w)));
}

async function main() {
  const src = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
  // 1) beatmap ids without a set id → resolve the set
  const loose = [...new Set(src.filter((x) => !x.s && x.b).map((x) => x.b))];
  console.error('resolve ' + loose.length + ' beatmap ids');
  const b2s = {};
  await pool(loose, 3, async (b) => {
    const j = await cached(path.join(cache, 'b', b + '.json'), async () => {
      const r = await get(META + '/b/' + b, 'json');
      return r && r.beatmapset_id ? { s: r.beatmapset_id } : null;
    });
    if (j) b2s[b] = j.s;
  });
  // recommendations per set: sources + categories + explicitly named difficulties
  const rec = new Map();
  for (const x of src) {
    const s = x.s || b2s[x.b];
    if (!s) continue;
    const r = rec.get(s) || { src: new Set(), cats: new Set(), diffs: new Set() };
    r.src.add(x.src);
    if (x.cat) r.cats.add(x.cat);
    if (x.b) r.diffs.add(x.b);
    rec.set(s, r);
  }
  const sets = [...rec.keys()];
  console.error('fetch ' + sets.length + ' sets');
  const info = {};
  await pool(sets, 3, async (s) => {
    info[s] = await cached(path.join(cache, 's', s + '.json'), async () => {
      if (CACHED_ONLY) return undefined;
      const j = await get(META + '/s/' + s, 'json');
      if (!j || !Array.isArray(j.beatmaps)) return undefined;
      return {
        id: j.id, title: j.title, artist: j.artist, creator: j.creator, status: j.status, plays: j.play_count || 0, favs: j.favourite_count || 0,
        beatmaps: j.beatmaps.filter((b) => b.mode === 'osu').map((b) => ({ id: b.id, v: b.version, st: b.difficulty_rating, len: b.total_length, md5: b.checksum, plays: b.playcount || 0 })),
      };
    });
  });
  if (banned) throw new Error('stopped: a host refused requests');
  // 2) analyse the standard difficulties between 1.8 and 7 stars (named ones + up to 4 more per set)
  const diffs = [];
  for (const s of sets) {
    const i = info[s];
    if (!i || !['ranked', 'approved', 'loved', 'qualified'].includes(i.status)) continue;
    const ok = i.beatmaps.filter((b) => b.st >= 1.8 && b.st <= 7 && b.len >= 30 && b.len <= 600).sort((x, y) => y.st - x.st);
    const named = ok.filter((b) => rec.get(s).diffs.has(b.id));
    const rest = ok.filter((b) => !rec.get(s).diffs.has(b.id));
    // spread the extra difficulties over the star range
    const pick = rest.length <= 4 ? rest : [0, 1, 2, 3].map((k) => rest[Math.round((k * (rest.length - 1)) / 3)]);
    for (const b of named.concat(pick)) diffs.push({ s, b });
  }
  // the most common player range first, so partial results are already useful
  const prio = (st) => (st >= 2.5 && st <= 5 ? 0 : st < 2.5 ? 1 : 2);
  diffs.sort((x, y) => prio(x.b.st) - prio(y.b.st));
  console.error('analyse ' + diffs.length + ' difficulties');
  const out = [];
  const write = () => {
    const maps = out.slice().sort((x, y) => x.st - y.st);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const meta = {
      v: 1, built: new Date().toISOString().slice(0, 10), count: maps.length,
      sources: ['osucatalog (osu.maselabs.com/maps)', 'community spreadsheets from r/osugame and the osu! forum', 'r/osugame map recommendations'],
    };
    fs.writeFileSync(outFile, JSON.stringify({ meta, maps }));
  };
  let since = 0;
  await pool(diffs, 4, async ({ s, b }, _k, w) => {
    if (++since >= 400) {
      since = 0;
      write();
    }
    const file = path.join(cache, 'osu', b.id + '.osu');
    let buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (!buf) {
      buf = await get(OSU_HOSTS[w % OSU_HOSTS.length](b.id), 'buf');
      if (!buf && w % OSU_HOSTS.length === 0) buf = await get(OSU_HOSTS[1](b.id), 'buf');
      if (!buf || !buf.subarray(0, 64).toString('latin1').includes('osu file format')) return;
      fs.writeFileSync(file, buf);
    }
    if (b.md5 && crypto.createHash('md5').update(buf).digest('hex') !== b.md5) return;
    let f = null;
    try {
      f = features(buf.toString('utf8'));
    } catch (e) {
      f = null;
    }
    if (!f) return;
    const i = info[s];
    const r = rec.get(s);
    const rd = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
    out.push({
      s, b: b.id, md5: b.md5, t: i.title, a: i.artist, c: i.creator, v: b.v, st: rd(b.st), len: b.len, st8: i.status[0],
      pl: i.plays, fv: i.favs, src: [...r.src].sort(), cat: [...r.cats].sort(), named: r.diffs.has(b.id) ? 1 : 0,
      f: { j: rd(f.jumpShare), jv: rd(f.jumpVel), jd: rd(f.jumpDist, 1), sr: rd(f.streamShare), bu: rd(f.burstShare), mr: f.maxRun, sl: rd(f.sliderShare), sc: rd(f.sliderComplex),
        od: f.od, ar: f.ar, cs: f.cs, bpm: f.bpm, dn: rd(f.density), n: f.objects, ln: Math.round(f.length) },
    });
  });
  if (banned) throw new Error('stopped: a host refused requests');
  write();
  console.error('wrote ' + out.length + ' difficulties from ' + new Set(out.map((x) => x.s)).size + ' sets → ' + outFile);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});

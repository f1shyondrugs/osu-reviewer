// Hub: navigation (Live / Progress / Maps → map → difficulty → replays / Replays / Replay detail),
// per-replay summaries and progress over time.
(function () {
  'use strict';
  const U = window.UI;
  const C = window.Charts;
  const A = window.OsuAnalysis;
  const R = window.OsuReplay;
  const P = window.OsuParser;
  const RV = window.ReplayView;
  const api = window.trainer || null;
  const $ = (id) => document.getElementById(id);
  const esc = U.esc;
  const SUMMARY_V = 2; // v2: accuracy as lazer shows it (incl. slider ticks and ends)

  const S = {
    replays: [], byId: new Map(), sums: {}, sets: new Map(), setReq: new Set(),
    view: 'live', tab: 'live', prev: 'progress', setKey: null, diffMd5: null,
    q: '', range: 'all', passedOnly: false, mapSort: 'recent', repSort: 'recent',
    queue: [], computing: false, done: 0, total: 0, init: null,
  };

  // ------------------------------------------------------------ routing
  function show(view, opt) {
    opt = opt || {};
    if (view !== 'replay' && view !== S.view && RV.pause) RV.pause();
    if (view === 'replay' && S.view !== 'replay') S.prev = S.view;
    S.view = view;
    if (['live', 'progress', 'practice', 'maps', 'replays'].includes(view)) S.tab = view;
    if (view === 'map') S.tab = 'maps';
    for (const v of document.querySelectorAll('.view')) v.classList.toggle('on', v.id === 'v-' + view);
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.v === S.tab);
    moveInd();
    if (!opt.keep) render(view);
    if (view === 'replay' && RV.resize) requestAnimationFrame(() => RV.resize());
    if (view === 'live' && window.LiveHost.resize) requestAnimationFrame(() => window.LiveHost.resize());
    if (view !== 'replay') sendPresence(view);
  }
  // Discord status: what the reviewer is showing (the main process decides what to publish)
  function sendPresence(view, extra) {
    if (!api || !api.setPresence) return;
    const sums = Object.values(S.sums || {});
    const accs = sums.filter((s) => typeof s.acc === 'number').map((s) => s.acc);
    const p = Object.assign({ view, plays: sums.length, avgAcc: accs.length ? accs.reduce((a, b) => a + b, 0) / accs.length : null }, extra || {});
    if (view === 'map') {
      const set = currentSet();
      if (set) {
        p.title = set.title || '';
        p.setId = set.setId || 0;
      }
    }
    api.setPresence(p);
  }
  window.LiveHost.active = () => S.view === 'live';
  RV.active = () => S.view === 'replay';
  RV.onBack = () => show(S.prev && S.prev !== 'replay' ? S.prev : 'progress');
  function moveInd() {
    const on = document.querySelector('.tab.on');
    const ind = $('tabInd');
    if (!on) return;
    // offsetLeft and the pill's left:0 both start at the padding edge of .tabs → no extra correction
    ind.style.width = on.offsetWidth + 'px';
    ind.style.transform = 'translateX(' + on.offsetLeft + 'px)';
  }
  function render(view) {
    if (view === 'progress') renderProgress();
    else if (view === 'practice') renderPractice();
    else if (view === 'maps') renderMaps();
    else if (view === 'map') renderMap();
    else if (view === 'replays') renderReplays();
  }
  let rerenderT = null;
  function rerenderSoon() {
    clearTimeout(rerenderT);
    rerenderT = setTimeout(() => {
      if (S.view === 'map') renderDiff();
      else if (S.view !== 'replay' && S.view !== 'live' && S.view !== 'practice') render(S.view);
    }, 250);
  }

  // --------------------------------------------------------------- data
  async function refresh() {
    if (!api) return;
    const res = await api.listReplays();
    S.replays = (res && res.replays) || [];
    S.byId = new Map(S.replays.map((e) => [e.id, e]));
    if (res && res.scanning && !S.replays.length) setTimeout(refresh, 1500);
    for (const e of S.replays) if (e.setId > 0) ensureSet(e.setId);
    enqueueMissing();
    if (S.view !== 'replay' && S.view !== 'live') render(S.view);
    status();
  }
  const sumOf = (e) => {
    const s = S.sums[e.id];
    return s && s.v === SUMMARY_V && s.mtime === e.mtimeMs ? s : null;
  };
  function enqueueMissing() {
    const todo = S.replays.filter((e) => e.hasMap && !sumOf(e) && !S.queue.includes(e.id)).map((e) => e.id);
    if (!todo.length) return;
    S.queue.push(...todo);
    S.total = S.done + S.queue.length;
    if (!S.computing) work();
  }
  async function work() {
    S.computing = true;
    const batch = [];
    while (S.queue.length) {
      const id = S.queue.shift();
      const e = S.byId.get(id);
      status();
      if (e) {
        try {
          const res = await api.loadReplay(id);
          if (res && res.ok && res.osu) {
            const replay = R.parseOsr(res.osr);
            const map = P.parseOsu(res.osu);
            if (map.mode === 0) {
              const s = makeSummary(e, A.analyze(map, replay), replay, map);
              S.sums[id] = s;
              batch.push(s);
            }
          }
        } catch (err) {
          /* broken replay: skip */
        }
      }
      S.done++;
      if (batch.length >= 8) api.putSummaries(batch.splice(0));
      if (S.done % 6 === 0) rerenderSoon();
      await new Promise((r) => setTimeout(r, 8)); // keep the UI responsive
    }
    if (batch.length) api.putSummaries(batch);
    S.computing = false;
    status();
    rerenderSoon();
  }
  function status() {
    const el = $('status');
    if (S.computing && S.queue.length) el.innerHTML = '<span class="spin"></span>Analysing replays ' + S.done + '/' + S.total;
    else el.innerHTML = S.replays.length ? U.icon('disc-3') + S.replays.length + ' replays' : '';
  }

  function makeSummary(e, rep, replay, map) {
    const F = rep.frames;
    const lastFrame = F.n ? F.t[F.n - 1] : 0;
    const objs = rep.proc.objects;
    let reached = 0;
    for (const o of objs) if (o.time <= lastFrame + 50) reached++;
    const c = rep.check.lazer;
    const rank = (replay.lazer && replay.lazer.rank) || U.gradeOf({ n300: c.great, n100: c.ok, n50: c.meh, miss: c.miss, mods: rep.meta.mods });
    const first = rep.proc.firstTime;
    const last = rep.proc.lastTime;
    const span = Math.max(1, last - first);
    const heat = new Array(60).fill(0);
    const add = (t, w) => {
      const b = Math.min(59, Math.max(0, Math.floor(((t - first) / span) * 60)));
      heat[b] += w;
    };
    for (const o of rep.objects) {
      if (o.res === 'miss') add(o.t, 1);
      else if (o.res === 'meh') add(o.t, 0.5);
      else if (o.res === 'ok') add(o.t, 0.2);
    }
    for (const ev of rep.sliderEvents) if (ev.kind !== 'tail') add(ev.t, 0.7);
    const r1 = (v) => Math.round(v * 10) / 10;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const mods = rep.meta.mods;
    const tp = (map.timingPoints || []).find((t) => t.uninherited && t.beatLength > 0);
    const am = rep.aim;
    return {
      v: SUMMARY_V, id: e.id, mtime: e.mtimeMs, md5: e.md5, date: e.date, setId: e.setId || 0,
      title: map.title, artist: map.artist, version: map.diffName, creator: map.creator,
      mods, rate: rep.meta.rate, rank, failed: rank === 'F' || reached < objs.length - 1, reach: objs.length ? reached / objs.length : 0, reachT: lastFrame,
      acc: rep.meta.acc, combo: rep.meta.combo, maxCombo: rep.proc.maxCombo, counts: { great: c.great, ok: c.ok, meh: c.meh, miss: c.miss },
      objects: objs.length, sliders: rep.sliders.count,
      timing: mods.includes('RX') || rep.timing.n < 10 ? null : { mean: r1(rep.timing.mean), ur: r1(rep.timing.ur), n: rep.timing.n },
      aim: mods.includes('AP') || am.n < 5 ? null : { along: r3(am.meanAlong / rep.meta.radius), px: r1(am.meanAlong), over: r3(am.over / am.n), under: r3(am.under / am.n), corr: r3(am.corrected / am.n), n: am.n },
      missRate: r3((rep.misses.n / Math.max(1, reached)) * 100), misses: rep.misses.n,
      breaks: rep.sliders.breaks, breakRate: r3((rep.sliders.breaks / Math.max(1, rep.sliders.count)) * 100),
      causes: rep.misses.causes, tips: rep.tips.slice(0, 5).map((t) => t.id),
      heat: heat.map((v) => Math.round(v * 100) / 100), first, last,
      base: { cs: map.cs, ar: map.ar, od: map.od, hp: map.hp }, bpm: tp ? Math.round(60000 / tp.beatLength) : 0, length: Math.round(span / 1000),
    };
  }

  // beatmap-set info (stars, status) – cached by the main process
  async function ensureSet(setId) {
    if (!api || S.setReq.has(setId)) return;
    S.setReq.add(setId);
    const info = await api.getSetInfo(setId);
    if (!info) return;
    S.sets.set(setId, info);
    for (const el of document.querySelectorAll('[data-stars-set="' + setId + '"]')) {
      const sr = starsFor({ setId, md5: el.dataset.md5, beatmapId: +el.dataset.bid });
      if (sr) el.outerHTML = el.dataset.dot ? dotHtml(sr, el.title) : U.starBadge(sr);
    }
    for (const el of document.querySelectorAll('[data-status-set="' + setId + '"]')) {
      el.textContent = info.status || '';
      el.className = 'status-chip ' + (info.status || '');
      el.style.display = info.status ? '' : 'none';
    }
  }
  function setBeatmap(e) {
    const info = S.sets.get(e.setId);
    if (!info) return null;
    return info.beatmaps.find((b) => b.checksum === e.md5) || info.beatmaps.find((b) => b.id === e.beatmapId) || null;
  }
  function starsFor(e) {
    const b = setBeatmap(e);
    return b ? b.stars : null;
  }
  const starsHtml = (e) => {
    const sr = starsFor(e);
    if (sr) return U.starBadge(sr);
    if (e.setId > 0) return '<span data-stars-set="' + e.setId + '" data-md5="' + e.md5 + '" data-bid="' + (e.beatmapId || 0) + '">' + U.starBadge(0) + '</span>';
    return U.starBadge(0);
  };
  const dotHtml = (sr, title) => '<i class="dot" title="' + esc(title || '') + '" style="background:' + U.starColour(sr) + '"></i>';
  const dotFor = (d) => {
    const sr = starsFor(d);
    const title = d.version + (sr ? ' · ' + sr.toFixed(2) + '★' : '');
    if (sr || !(d.setId > 0)) return dotHtml(sr || 0, title);
    return '<i class="dot" data-dot="1" data-stars-set="' + d.setId + '" data-md5="' + d.md5 + '" data-bid="' + (d.beatmapId || 0) + '" title="' + esc(title) + '" style="background:var(--bg4)"></i>';
  };

  // filters
  function matches(e) {
    if (!S.q) return true;
    const s = (e.title + ' ' + e.artist + ' ' + e.version + ' ' + (e.creator || '')).toLowerCase();
    return S.q.split(/\s+/).every((w) => s.includes(w));
  }
  function inRange(e) {
    if (S.range === 'all') return true;
    return e.date >= Date.now() - (S.range === '7' ? 7 : 30) * 86400000;
  }

  // map sets → difficulties → plays
  const setKeyOf = (e) => (e.setId > 0 ? 's' + e.setId : 't' + (e.title + '|' + e.artist).toLowerCase());
  function bestOf(plays) {
    const sums = plays.map(sumOf).filter(Boolean);
    const passed = sums.filter((s) => !s.failed);
    const pool = passed.length ? passed : sums;
    if (pool.length) return pool.reduce((a, b) => (b.acc > a.acc ? b : a));
    const e = plays.reduce((a, b) => (b.acc > a.acc ? b : a));
    return { acc: e.acc, rank: U.gradeOf(e) };
  }
  // best grade you got (S beats an A with higher accuracy); fails only count when there is nothing else
  const GRADE_ORDER = ['XH', 'X', 'SH', 'S', 'A', 'B', 'C', 'D', 'F'];
  function bestGradeOf(plays) {
    const all = plays.map((e) => {
      const s = sumOf(e);
      return s ? { acc: s.acc, rank: s.rank, failed: s.failed } : { acc: e.acc, rank: U.gradeOf(e), failed: e.rank === 'F' };
    });
    const passed = all.filter((p) => !p.failed);
    const no = (g) => (GRADE_ORDER.indexOf(g) + 1 || GRADE_ORDER.length + 1);
    return (passed.length ? passed : all).reduce((a, b) => (no(b.rank) < no(a.rank) || (b.rank === a.rank && b.acc > a.acc) ? b : a));
  }
  function buildSets(filter) {
    const m = new Map();
    for (const e of S.replays) {
      if (filter && !matches(e)) continue;
      const k = setKeyOf(e);
      let set = m.get(k);
      if (!set) {
        set = { key: k, setId: e.setId, md5: e.md5, title: e.title, artist: e.artist, creator: e.creator, diffs: new Map(), plays: [] };
        m.set(k, set);
      }
      let d = set.diffs.get(e.md5);
      if (!d) {
        d = { md5: e.md5, setId: e.setId, beatmapId: e.beatmapId, version: e.version, creator: e.creator, title: e.title, artist: e.artist, plays: [] };
        set.diffs.set(e.md5, d);
      }
      d.plays.push(e);
      set.plays.push(e);
    }
    for (const set of m.values()) {
      for (const d of set.diffs.values()) {
        d.plays.sort((a, b) => a.date - b.date);
        d.last = d.plays[d.plays.length - 1].date;
        d.sums = d.plays.map(sumOf).filter(Boolean).sort((a, b) => a.date - b.date);
        d.best = bestOf(d.plays);
        d.top = bestGradeOf(d.plays);
      }
      set.diffList = [...set.diffs.values()].sort((a, b) => (starsFor(a) || 0) - (starsFor(b) || 0) || a.version.localeCompare(b.version));
      set.plays.sort((a, b) => a.date - b.date);
      set.last = set.plays[set.plays.length - 1].date;
      set.best = bestOf(set.plays);
      set.top = bestGradeOf(set.plays);
      set.maxStars = Math.max(0, ...set.diffList.map((d) => starsFor(d) || 0));
    }
    return [...m.values()];
  }

  // ------------------------------------------------------------ trends
  function mean(a) {
    return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  }
  // compares your last third of plays with the plays before (up to twice as many)
  function trend(vals, m) {
    const n = vals.length;
    if (n < 6) return { cls: '', icon: 'minus', txt: 'not enough data', few: true, n };
    const k = Math.max(3, Math.floor(n / 3));
    const recent = vals.slice(-k);
    const before = vals.slice(Math.max(0, n - 3 * k), n - k);
    const f = m.better === 'zero' ? Math.abs : (v) => v;
    const mr = mean(recent.map(f));
    const mb = mean(before.map(f));
    const d = mr - mb;
    const rel = Math.abs(d) / Math.max(Math.abs(mb), 1e-9);
    const base = { n, k, kb: before.length, from: n - k - before.length + 1, to: n - k, rawNow: mean(recent), rawBefore: mean(before), d, rel, mr, mb,
      best: m.better === 'up' ? Math.max(...vals) : m.better === 'down' ? Math.min(...vals) : vals.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)) };
    if (Math.abs(d) < m.minAbs || (rel < 0.06 && Math.abs(mb) > 1e-6)) return Object.assign(base, { cls: '', icon: 'arrow-right', txt: 'stable', stable: true });
    const good = m.better === 'up' ? d > 0 : d < 0;
    const amt = Math.abs(d).toFixed(m.dec || 0) + (m.unit || '');
    const how = m.better === 'zero' ? (d < 0 ? amt + ' closer' : amt + ' further off') : U.signed(d, m.dec || 0) + (m.unit || '');
    return Object.assign(base, { cls: good ? 'better' : 'worse', icon: good ? 'trending-up' : 'trending-down', txt: (good ? 'better' : 'worse') + ' · ' + how, good, amt });
  }
  // details shown when hovering a trend badge
  function trendTip(m, t) {
    const rule = m.better === 'up' ? 'higher is better' : m.better === 'down' ? 'lower is better' : 'closer to 0 is better';
    if (t.few) {
      return '<div class="tt-rich"><div class="tt-head"><span class="tt-ic">' + U.icon('minus') + '</span><div><b>' + esc(m.title) + '</b><small>Not enough plays for a trend yet</small></div></div>' +
        '<div class="tt-note">A trend needs at least 6 plays – you have ' + t.n + ' in this range.</div></div>';
    }
    const verdict = t.stable ? 'About the same as before' : t.good ? 'You are getting better' : 'This got worse recently';
    const pct = Math.round(t.rel * 100);
    const change = t.stable
      ? 'No real change (' + (Math.abs(t.d) < 1e-9 ? '0' : U.signed(t.d, m.dec || 0)) + (m.unit || '') + ')'
      : (t.good ? 'Improved' : 'Worse') + ' by ' + t.amt + (isFinite(pct) && Math.abs(t.mb) > 1e-6 ? ' (' + pct + ' %)' : '');
    return '<div class="tt-rich"><div class="tt-head"><span class="tt-ic ' + t.cls + '">' + U.icon(t.icon) + '</span><div><b>' + esc(m.title) + '</b><small>' + verdict + '</small></div></div>' +
      '<div class="tt-cmp"><div><small>Before</small><b>' + esc(m.fmt(t.rawBefore)) + '</b><span>plays ' + t.from + '–' + t.to + '</span></div>' + U.icon('arrow-right') +
      '<div><small>Now</small><b>' + esc(m.fmt(t.rawNow)) + '</b><span>last ' + t.k + ' plays</span></div></div>' +
      '<div class="tt-delta ' + t.cls + '">' + U.icon(t.icon) + esc(change) + '</div>' +
      '<div class="tt-note">' + esc(rule) + ' · best single play ' + esc(m.fmt(t.best)) + (m.better === 'zero' ? ' · compared by distance from 0' : '') + '</div></div>';
  }
  const trendChip = (t, id) => '<span class="trend ' + t.cls + '"' + (id ? ' data-trend="' + id + '"' : '') + '>' + U.icon(t.icon) + esc(t.txt) + '</span>';
  const trendBadge = (t, id) => '<span class="trend ic-only ' + t.cls + '" data-trend="' + id + '">' + U.icon(t.icon) + '</span>';
  function bindTrendTips(root, sums) {
    for (const el of root.querySelectorAll('[data-trend]')) {
      const m = metric(el.dataset.trend);
      const t = trend(series(sums, m).map((p) => p.y), m);
      C.bindTip(el, () => trendTip(m, t));
    }
  }

  const METRICS = [
    { id: 'timing', title: 'Timing offset', icon: 'timer', hint: 'avg per play · 0 = perfect, + late, − early', get: (s) => s.timing && s.timing.mean,
      better: 'zero', dec: 1, unit: ' ms', fmt: (v) => U.signed(v, 1) + ' ms', axis: (v) => v.toFixed(0), zero: true, minSpan: 10, minAbs: 1.5, labels: ['late', 'early'], color: '#66ccff' },
    { id: 'ur', title: 'Unstable rate', icon: 'activity', hint: 'spread of your clicks · lower = more consistent', get: (s) => s.timing && s.timing.ur,
      better: 'down', dec: 0, fmt: (v) => v.toFixed(0), minAbs: 5, color: '#c77dff' },
    { id: 'aim', title: 'Jump landing', icon: 'crosshair', hint: '% of circle radius · + overflick, − too short', get: (s) => s.aim && s.aim.along * 100,
      better: 'zero', dec: 0, unit: ' %', fmt: (v) => U.signed(v, 0) + ' %', axis: (v) => v.toFixed(0), zero: true, minSpan: 20, minAbs: 2, labels: ['overflick', 'too short'], color: '#ff66ab' },
    { id: 'acc', title: 'Accuracy', icon: 'target', hint: 'accuracy per play', get: (s) => s.acc * 100, better: 'up', dec: 2, unit: ' %', fmt: (v) => v.toFixed(2) + ' %', axis: (v) => v.toFixed(0), minAbs: 0.3, color: '#b3d944' },
    { id: 'miss', title: 'Misses / 100 objects', icon: 'circle-x', hint: 'fails only count up to the fail', get: (s) => s.missRate, better: 'down', dec: 1, fmt: (v) => v.toFixed(1), axis: (v) => v.toFixed(0), minAbs: 0.3, color: '#ff4b5c' },
    { id: 'breaks', title: 'Slider breaks / 100 sliders', icon: 'spline', hint: 'released early or slipped out', get: (s) => (s.sliders >= 5 ? s.breakRate : null), better: 'down', dec: 1, fmt: (v) => v.toFixed(1), axis: (v) => v.toFixed(0), minAbs: 0.3, color: '#ffcc22' },
  ];
  const metric = (id) => METRICS.find((m) => m.id === id);
  const CAUSE = {
    aim: 'Clicked next to it', skipped: 'Skipped a note', early: 'Way too early', notelock: 'Notelock', late: 'Too late',
    noclick: 'Not clicked', 'noclick-there': 'Not clicked (cursor there)',
  };
  const TIPNAME = {
    overflick: 'Overflick', underaim: 'Aiming too short', corrected: 'Overshoot + correction', aimmiss: 'Clicked next to it', noclick: 'Not clicked',
    earlymiss: 'Clicked way too early', latemiss: 'Clicked too late', bias: 'Timing offset', catbias: 'Jumps vs. streams timing', keybias: 'One key slower',
    stamina: 'Worse second half', sliderbreak: 'Slider breaks', sliderend: 'Missed slider ends',
  };

  function series(sums, m) {
    return sums.map((s) => ({ s, y: m.get(s) })).filter((p) => p.y != null && isFinite(p.y)).map((p) => ({
      y: p.y, date: p.s.date, id: p.s.id, label: p.s.title + ' [' + p.s.version + ']',
    }));
  }
  // banner layers: online cover → local background → generated pattern (a failed layer is simply transparent)
  function bannerStyle(e) {
    const layers = ['linear-gradient(180deg, rgba(12,8,11,.05) 0%, rgba(12,8,11,.35) 45%, rgba(12,8,11,.92) 100%)'];
    if (e.setId > 0) layers.push('url("reviewer://cover/' + e.setId + '/card@2x")');
    if (e.md5) layers.push('url("reviewer://bg/' + e.md5 + '")');
    layers.push('url("data:image/svg+xml;utf8,' + encodeURIComponent(U.genCover(e.md5 || e.title || '')) + '")');
    return 'background-image:' + layers.join(',');
  }
  // tooltip of a chart point: map banner + the value + the play's key numbers
  const tipFor = (p, val, m) => {
    const s = S.sums[p.id];
    const e = S.byId.get(p.id) || s || {};
    if (!s) return '<b>' + esc(p.label) + '</b><div class="mut">' + esc(val) + '</div>';
    const meta = [U.pct(s.acc), s.counts.miss + ' miss', s.combo + 'x'].concat(s.failed ? ['FAIL'] : []);
    return '<div class="tt-banner" style=\'' + bannerStyle({ setId: s.setId, md5: s.md5, title: s.title }) + '\'>' + U.grade(s.rank) +
      '<div class="tt-bt"><b>' + esc(s.title) + '</b><span>' + starsHtml({ setId: s.setId, md5: s.md5, beatmapId: e.beatmapId || 0 }) + esc(s.version) + ' ' + U.mods(s.mods) + '</span></div></div>' +
      '<div class="tt-body"><div class="tt-val"><small>' + esc(m ? m.title : '') + '</small><b>' + esc(val) + '</b></div>' +
      '<div class="tt-meta">' + esc(meta.join(' · ')) + '</div><div class="tt-hint">' + U.icon('calendar') + esc(U.date(p.date) + ' · ' + U.ago(p.date)) +
      '<span class="sp"></span>' + U.icon('play') + 'click to open</div></div>';
  };
  function chartCard(m, sums, i) {
    const t = trend(series(sums, m).map((p) => p.y), m);
    return '<div class="card chartCard" style="--i:' + i + '"><div class="chartHead"><div><h3>' + U.icon(m.icon) + esc(m.title) + '</h3><div class="hint">' + esc(m.hint) + '</div></div>' +
      trendChip(t, m.id) + '</div><canvas data-metric="' + m.id + '"></canvas></div>';
  }
  function mountCharts(root, sums, smooth) {
    for (const cv of root.querySelectorAll('canvas[data-metric]')) {
      const m = metric(cv.dataset.metric);
      C.line(cv, { points: series(sums, m), smooth: smooth || 5, color: m.color, zero: m.zero, minSpan: m.minSpan, fmt: m.fmt, axis: m.axis, labels: m.labels, robust: true,
        tooltip: (p, val) => tipFor(p, val, m), onClick: (p) => openReplay(p.id) });
    }
    bindTrendTips(root, sums);
  }
  function emptyBox(title, text) {
    return '<div class="empty"><div>' + U.icon('disc-3', 'big') + '<h1>' + esc(title) + '</h1><p class="sub">' + esc(text) + '</p></div></div>';
  }

  // ----------------------------------------------------------- progress
  function renderProgress() {
    const el = $('v-progress');
    const all = S.replays.map(sumOf).filter(Boolean).filter((s) => inRange(s) && matches(s) && (!S.passedOnly || !s.failed)).sort((a, b) => a.date - b.date);
    const chips = (key, opts) => opts.map(([v, l]) => '<button class="chip' + (S[key] === v ? ' on' : '') + '" data-k="' + key + '" data-v="' + v + '">' + l + '</button>').join('');
    const head = '<div class="phead"><h1>Progress</h1><span class="sub">' + all.length + ' plays' + (S.q ? ' · filter “' + esc(S.q) + '”' : '') +
      ' · each dot is a play, the line is the moving average · click a dot to open it</span><span class="sp"></span><div class="row">' +
      chips('range', [['7', '7 days'], ['30', '30 days'], ['all', 'All']]) +
      '<button class="chip' + (S.passedOnly ? ' on' : '') + '" data-k="passedOnly">' + U.icon('check') + 'Passed only</button></div></div>';
    if (!all.length) {
      el.innerHTML = head + (S.replays.length
        ? emptyBox(S.computing ? 'Analysing your replays …' : 'No plays in this range', S.computing ? 'This only happens once.' : 'Pick another range.')
        : emptyBox('No replays yet', 'Play a map in osu! – it shows up here afterwards.'));
      bindChips(el);
      return;
    }
    const tile = (m, label, i) => {
      const vals = series(all, m).map((p) => p.y);
      const k = Math.max(1, Math.min(5, vals.length));
      const cur = vals.length ? mean(vals.slice(-k)) : NaN;
      const dec = m.id === 'acc' ? 2 : m.id === 'ur' ? 0 : 1;
      const unit = m.id === 'timing' ? 'ms' : m.id === 'aim' || m.id === 'acc' ? '%' : '';
      return '<div class="card tile t2" style="--i:' + i + '"><div class="tTop"><div class="k">' + U.icon(m.icon) + '<div>' + esc(label) + '<small>avg of your last ' + k + ' plays</small></div></div>' +
        '<div class="tVal"><span class="v num"><span data-count="' + (isFinite(cur) ? cur.toFixed(dec) : 'x') + '" data-dec="' + dec + '"' + ((m.id === 'timing' || m.id === 'aim') && cur > 0 ? ' data-prefix="+"' : '') + '>–</span><small>' + unit + '</small></span>' +
        trendBadge(trend(vals, m), m.id) + '</div></div><canvas data-spark="' + m.id + '"></canvas></div>';
    };
    const causes = {};
    const tips = {};
    for (const s of all) {
      for (const k of Object.keys(s.causes || {})) causes[k] = (causes[k] || 0) + s.causes[k];
      for (const t of s.tips || []) if (TIPNAME[t]) tips[t] = (tips[t] || 0) + 1;
    }
    const ck = Object.keys(causes).sort((a, b) => causes[b] - causes[a]).slice(0, 5);
    const tk = Object.keys(tips).sort((a, b) => tips[b] - tips[a]).slice(0, 5);
    const maxC = ck.length ? causes[ck[0]] : 1;
    const bar = (label, w, val) => '<div class="barRow"><span>' + esc(label) + '</span><div class="track"><div class="fill" style="width:' + w + '%"></div></div><b class="num" style="text-align:right">' + val + '</b></div>';
    const recent = S.replays.filter(matches).slice(0, 12);
    el.innerHTML = head +
      '<div class="grid tiles stagger">' + tile(metric('timing'), 'Timing offset', 0) + tile(metric('ur'), 'Consistency · UR', 1) + tile(metric('aim'), 'Jump landing', 2) + tile(metric('acc'), 'Accuracy', 3) + '</div>' +
      '<div class="dash grow stagger">' + METRICS.map((m, i) => chartCard(m, all, i + 4)).join('') +
      '<div class="side">' +
      '<div class="card bars" style="--i:10"><h2>' + U.icon('circle-x') + 'Why you miss</h2>' + (ck.length ? ck.map((k) => bar(CAUSE[k] || k, Math.round((100 * causes[k]) / maxC), causes[k])).join('') : '<div class="mut">No misses</div>') + '</div>' +
      '<div class="card bars" style="--i:11"><h2>' + U.icon('flame') + 'Most common issues</h2>' + (tk.length ? tk.map((k) => bar(TIPNAME[k], Math.round((100 * tips[k]) / all.length), tips[k] + '/' + all.length)).join('') : '<div class="mut">Nothing stands out</div>') + '</div>' +
      '<div class="card grow" style="--i:12"><h2>' + U.icon('history') + 'Recent plays</h2><div class="scroll">' + recent.map(miniRow).join('') + '</div></div>' +
      '</div></div>';
    bindChips(el);
    bindRows(el);
    U.loadCovers(el);
    U.countUp(el);
    for (const cv of el.querySelectorAll('canvas[data-spark]')) {
      const m = metric(cv.dataset.spark);
      C.spark(cv, series(all, m).map((p) => p.y), m.color);
    }
    mountCharts(el, all);
  }
  function bindChips(el) {
    for (const b of el.querySelectorAll('.chip[data-k]')) {
      b.onclick = () => {
        const k = b.dataset.k;
        if (k === 'passedOnly') S.passedOnly = !S.passedOnly;
        else S[k] = b.dataset.v;
        render(S.view);
      };
    }
  }

  // ----------------------------------------------------------- practice
  function renderPractice() {
    window.PracticeView.render({
      sums: S.replays.map(sumOf).filter(Boolean),
      starsFor,
      openReplay,
      played: [...new Set(S.replays.map((e) => e.md5))],
      isActive: () => S.view === 'practice',
    });
  }

  // -------------------------------------------------------------- rows
  function miniRow(e) {
    const s = sumOf(e);
    return '<div class="mini" data-id="' + e.id + '"><div class="thumb">' + U.coverImg(U.coverUrls(e, 'list@2x')) + '</div>' +
      '<div style="min-width:0"><b>' + esc(e.title || 'Unknown map') + '</b><span>' + esc(e.version) + ' · ' + esc(U.ago(e.date)) + '</span></div>' +
      '<div class="r">' + U.grade(s ? s.rank : U.gradeOf(e)) + U.pct(e.acc, 1) + '</div></div>';
  }
  function rowHtml(e, i) {
    const s = sumOf(e);
    const g = s ? s.rank : U.gradeOf(e);
    const ur = s && s.timing ? Math.round(s.timing.ur) : '–';
    return '<div class="rrow" data-id="' + e.id + '" style="--i:' + (i || 0) + '"><div class="thumb">' + U.coverImg(U.coverUrls(e, 'list@2x')) + '</div>' +
      '<div class="ti"><b>' + esc(e.title || 'Unknown map') + '</b><span>' + starsHtml(e) + esc(e.version || '') + ' ' + U.mods(e.mods) + (s && s.failed ? '<span class="fail">FAIL' + (s.reach < 0.97 ? ' at ' + Math.round(s.reach * 100) + ' %' : '') + '</span>' : '') + '</span></div>' +
      '<div class="c">' + U.grade(g) + '</div><div class="c"><b>' + U.pct(e.acc) + '</b><small>acc</small></div>' +
      '<div class="c" style="color:' + (e.miss ? 'var(--miss)' : 'var(--good)') + '"><b>' + e.miss + '</b><small>miss</small></div>' +
      '<div class="c"><b>' + e.combo + 'x</b><small>combo</small></div><div class="c"><b>' + ur + '</b><small>UR</small></div>' +
      '<div class="c"><b style="font-weight:600">' + esc(U.ago(e.date)) + '</b><small>' + esc(U.date(e.date)) + '</small></div></div>';
  }
  function bindRows(el) {
    for (const r of el.querySelectorAll('[data-id]')) r.onclick = () => openReplay(r.dataset.id);
  }
  const rowHead = '<div class="rhead"><span></span><span>Map</span><span>Rank</span><span>Acc</span><span>Miss</span><span>Combo</span><span>UR</span><span>Played</span></div>';

  // --------------------------------------------------------------- maps
  function renderMaps() {
    const el = $('v-maps');
    const sets = buildSets(true);
    const sorts = { recent: (a, b) => b.last - a.last, plays: (a, b) => b.plays.length - a.plays.length || b.last - a.last, title: (a, b) => a.title.localeCompare(b.title),
      stars: (a, b) => b.maxStars - a.maxStars };
    sets.sort(sorts[S.mapSort] || sorts.recent);
    const chips = [['recent', 'Recently played'], ['plays', 'Most attempts'], ['stars', 'Stars'], ['title', 'Title']]
      .map(([v, l]) => '<button class="chip' + (S.mapSort === v ? ' on' : '') + '" data-sort="' + v + '">' + l + '</button>').join('');
    let h = '<div class="phead"><h1>Maps</h1><span class="sub">' + sets.length + ' beatmaps · click one for its difficulties and your attempts</span><span class="sp"></span><div class="row">' + chips + '</div></div>';
    if (!sets.length) h += emptyBox(S.q ? 'Nothing found' : 'No maps yet', S.q ? 'Try another search.' : 'Play a map in osu!.');
    h += '<div class="grid mapGrid stagger">' + sets.map((set, i) => {
      const info = S.sets.get(set.setId);
      const accs = set.plays.map((e) => e.acc * 100);
      return '<div class="mcard" data-key="' + esc(set.key) + '" style="--i:' + Math.min(i, 24) + '"><div class="cover"><div class="bg">' + U.genCover(set.md5) + U.coverImg(U.coverUrls(set, 'card@2x')) + '</div>' +
        '<span class="status-chip ' + esc(info ? info.status : '') + '" data-status-set="' + set.setId + '"' + (info && info.status ? '' : ' style="display:none"') + '>' + esc(info ? info.status : '') + '</span>' +
        '<div class="over"><div class="t">' + esc(set.title || 'Unknown map') + '</div><div class="a">' + esc(set.artist) + (set.creator ? ' · mapped by ' + esc(set.creator) : '') + '</div></div></div>' +
        '<div class="mbody"><div class="diffs"><span class="dots">' + set.diffList.map(dotFor).join('') + '</span>' + set.diffList.length + (set.diffList.length === 1 ? ' difficulty · ' + esc(set.diffList[0].version) : ' difficulties') + '</div>' +
        '<div class="mstats"><span title="Attempts">' + U.icon('history') + set.plays.length + '</span><span title="Best grade">' + U.grade(set.top.rank) + '</span><span title="Best accuracy">' + U.icon('target') + U.pct(set.best.acc) + '</span>' +
        '<span title="Last played">' + U.icon('clock') + esc(U.ago(set.last)) + '</span>' + (accs.length > 1 ? '<canvas data-accs="' + accs.map((v) => v.toFixed(2)).join(',') + '"></canvas>' : '') + '</div></div></div>';
    }).join('') + '</div>';
    el.innerHTML = h;
    for (const b of el.querySelectorAll('.chip[data-sort]')) b.onclick = () => {
      S.mapSort = b.dataset.sort;
      renderMaps();
    };
    for (const c of el.querySelectorAll('.mcard')) c.onclick = () => openSet(c.dataset.key);
    U.loadCovers(el);
    for (const cv of el.querySelectorAll('canvas[data-accs]')) C.spark(cv, cv.dataset.accs.split(',').map(Number), '#ff66ab');
  }
  function openSet(key, md5) {
    S.setKey = key;
    S.diffMd5 = md5 || null;
    show('map');
  }

  // ---------------------------------------------------- map → difficulty
  function currentSet() {
    return buildSets(false).find((x) => x.key === S.setKey) || null;
  }
  function renderMap() {
    const el = $('v-map');
    const set = currentSet();
    if (!set) {
      el.innerHTML = emptyBox('Map not found', '');
      return;
    }
    if (!S.diffMd5 || !set.diffs.has(S.diffMd5)) S.diffMd5 = set.diffList.slice().sort((a, b) => b.plays.length - a.plays.length || b.last - a.last)[0].md5;
    const info = S.sets.get(set.setId);
    el.innerHTML = '<div class="hero"><div class="bg">' + U.coverImg(U.coverUrls(set, 'cover@2x')) + '</div><div class="back"><button class="btn" id="mapBack">' + U.icon('arrow-left') + ' Maps</button></div>' +
      '<div class="in"><div><h1>' + esc(set.title) + '</h1><div class="a">' + esc(set.artist) + (set.creator ? ' · mapped by <b>' + esc(set.creator) + '</b>' : '') +
      (info && info.status ? ' · <span style="text-transform:capitalize">' + esc(info.status) + '</span>' : '') + '</div></div></div></div>' +
      '<div class="diffTabs">' + set.diffList.map((d) => '<button class="diffTab' + (d.md5 === S.diffMd5 ? ' on' : '') + '" data-md5="' + d.md5 + '">' + starsHtml(d) + esc(d.version) +
        '<small>' + d.plays.length + (d.plays.length === 1 ? ' play' : ' plays') + '</small></button>').join('') + '</div>' +
      '<div class="mapBody grow" id="diffBody"></div>';
    $('mapBack').onclick = () => show('maps');
    for (const b of el.querySelectorAll('.diffTab')) {
      b.onclick = () => {
        S.diffMd5 = b.dataset.md5;
        for (const x of el.querySelectorAll('.diffTab')) x.classList.toggle('on', x === b);
        renderDiff();
      };
    }
    U.loadCovers(el);
    renderDiff(set);
  }
  function renderDiff(set) {
    set = set || currentSet();
    const body = $('diffBody');
    if (!set || !body) return;
    const d = set.diffs.get(S.diffMd5);
    if (!d) return;
    const sums = d.sums;
    const any = sums[sums.length - 1];
    const bm = setBeatmap(d);
    const base = bm ? { cs: bm.cs, ar: bm.ar, od: bm.od, hp: bm.hp, bpm: bm.bpm, length: bm.length } : any ? Object.assign({ bpm: any.bpm, length: any.length }, any.base) : null;
    const facts = base ? 'CS ' + (+base.cs).toFixed(1) + ' · AR ' + (+base.ar).toFixed(1) + ' · OD ' + (+base.od).toFixed(1) + ' · ' + Math.round(base.bpm) + ' BPM · ' + U.dur(base.length * 1000) : '';
    const urs = sums.filter((s) => s.timing).map((s) => s.timing.ur);
    const firstAcc = sums.length ? sums[0].acc : 0;
    const lastAcc = sums.length ? sums[sums.length - 1].acc : 0;
    let left = '<div class="mapLeft">';
    left += '<div class="grid tiles stagger">' +
      '<div class="card tile" style="--i:0"><div class="k">' + U.icon('history') + 'Attempts</div><div class="v"><span data-count="' + d.plays.length + '">0</span></div><span class="mut">' + sums.filter((s) => !s.failed).length + ' passed</span></div>' +
      '<div class="card tile" style="--i:1"><div class="k">' + U.icon('trophy') + 'Best accuracy</div><div class="v">' + U.grade(d.best.rank, true) + ' <span data-count="' + (d.best.acc * 100).toFixed(2) + '" data-dec="2">0</span><small>%</small></div>' +
      (d.top.rank !== d.best.rank ? '<span class="mut">Best grade ' + U.grade(d.top.rank) + ' with ' + U.pct(d.top.acc) + '</span>' : '') + '</div>' +
      '<div class="card tile" style="--i:2"><div class="k">' + U.icon('target') + 'Acc first → last</div><div class="v num" style="font-size:19px">' + U.pct(firstAcc) + ' → ' + U.pct(lastAcc) + '</div>' +
      (sums.length > 1 ? '<span class="trend ' + (lastAcc > firstAcc + 0.003 ? 'better' : lastAcc < firstAcc - 0.003 ? 'worse' : '') + '">' + U.icon(lastAcc >= firstAcc ? 'trending-up' : 'trending-down') + U.signed((lastAcc - firstAcc) * 100, 2) + ' %</span>' : '') + '</div>' +
      '<div class="card tile" style="--i:3"><div class="k">' + U.icon('activity') + 'Avg unstable rate</div><div class="v"><span data-count="' + (urs.length ? mean(urs).toFixed(0) : 'x') + '">–</span></div><span class="mut">' + esc(facts) + '</span></div></div>';
    if (sums.length) {
      left += '<div class="card heatCard" style="animation:rise .5s var(--ease) both"><h2>' + U.icon('map') + 'Where you make mistakes <span class="mut" style="text-transform:none;letter-spacing:0;font-weight:600">· all ' + sums.length + ' attempts · click to jump into the latest replay</span></h2>' +
        '<div class="heat"><canvas id="heatCv"></canvas></div><div class="heatAxis"><span>0:00</span><span>' + U.dur((any.last - any.first) / (any.rate || 1)) + '</span></div></div>' +
        '<div class="mapCharts stagger">' + ['acc', 'miss', 'ur', 'timing'].map((id, i) => chartCard(metric(id), sums, i + 4)).join('') + '</div>';
    } else {
      left += emptyBox('Not analysed yet', S.computing ? 'Your replays are being analysed …' : 'The beatmap file is missing.');
    }
    left += '</div>';
    const plays = d.plays.slice().reverse();
    const right = '<div class="card attempts"><h2>' + U.icon('list') + 'Attempts</h2><div class="ahead"><span>#</span><span></span><span>Played</span><span>Acc</span><span>Miss</span><span>UR</span></div><div class="scroll">' +
      plays.map((e, i) => {
        const s = sumOf(e);
        return '<div class="arow" data-id="' + e.id + '" style="--i:' + Math.min(i, 20) + '"><span class="n">' + (plays.length - i) + '</span>' + U.grade(s ? s.rank : U.gradeOf(e)) +
          '<span class="when">' + esc(U.ago(e.date)) + ' ' + U.mods(e.mods) + (s && s.failed ? ' <span class="fail">FAIL</span>' : '') + '</span>' +
          '<span class="c"><b>' + U.pct(e.acc) + '</b></span><span class="c" style="color:' + (e.miss ? 'var(--miss)' : 'var(--good)') + '">' + e.miss + '</span>' +
          '<span class="c">' + (s && s.timing ? Math.round(s.timing.ur) : '–') + '</span></div>';
      }).join('') + '</div></div>';
    body.innerHTML = left + right;
    bindRows(body);
    U.countUp(body);
    if (sums.length) {
      mountCharts(body, sums, 3);
      drawHeat(sums, d);
    }
  }
  function drawHeat(sums, d) {
    const cv = $('heatCv');
    const bins = 60;
    const err = new Array(bins).fill(0);
    const cnt = new Array(bins).fill(0);
    for (const s of sums) {
      const reachBin = Math.floor(((s.reachT - s.first) / Math.max(1, s.last - s.first)) * bins);
      for (let b = 0; b < bins && b <= reachBin; b++) {
        err[b] += s.heat[b] || 0;
        cnt[b]++;
      }
    }
    const val = err.map((e, b) => (cnt[b] ? e / cnt[b] : 0));
    const mx = Math.max(0.5, ...val);
    const start = performance.now();
    const draw = (now) => {
      if (!cv.isConnected) return;
      const k = U.reduced() ? 1 : Math.min(1, (now - start) / 900);
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth;
      const h = cv.clientHeight;
      cv.width = w * dpr;
      cv.height = h * dpr;
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const bw = w / bins;
      for (let b = 0; b < bins; b++) {
        const local = Math.max(0, Math.min(1, k * 1.6 - (b / bins) * 0.6));
        const v = (val[b] / mx) * U.easeOutCubic(local);
        ctx.fillStyle = cnt[b] ? 'hsla(' + (333 + 27 * v) + ',90%,' + (20 + 42 * v) + '%,' + (0.25 + 0.75 * v) + ')' : 'rgba(255,255,255,0.03)';
        const bh = Math.max(3, v * (h - 4));
        ctx.fillRect(b * bw + 1, h - bh, bw - 2, bh);
      }
      if (k < 1) requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    const any = sums[sums.length - 1];
    const timeOf = (b) => any.first + ((any.last - any.first) * b) / bins;
    const tipEl = () => document.querySelector('.tooltip') || document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tooltip' }));
    cv.onmousemove = (e) => {
      const r = cv.getBoundingClientRect();
      const b = Math.max(0, Math.min(bins - 1, Math.floor(((e.clientX - r.left) / r.width) * bins)));
      const rate = any.rate || 1;
      const t = tipEl();
      t.innerHTML = '<b>' + U.dur((timeOf(b) - any.first) / rate) + ' – ' + U.dur((timeOf(b + 1) - any.first) / rate) + '</b>' +
        (cnt[b] ? 'avg ' + val[b].toFixed(2) + ' mistake points per attempt · ' + cnt[b] + ' attempts got here' : 'never got this far');
      t.style.opacity = '1';
      t.style.left = e.clientX + 14 + 'px';
      t.style.top = e.clientY - 60 + 'px';
    };
    cv.onmouseleave = () => (tipEl().style.opacity = '0');
    cv.onclick = (e) => {
      const r = cv.getBoundingClientRect();
      const b = Math.floor(((e.clientX - r.left) / r.width) * bins);
      openReplay(d.plays[d.plays.length - 1].id, timeOf(b) - 500);
    };
  }

  // ------------------------------------------------------------ replays
  function renderReplays() {
    const el = $('v-replays');
    const list = S.replays.filter(matches);
    const sorts = { recent: (a, b) => b.date - a.date, acc: (a, b) => b.acc - a.acc, miss: (a, b) => b.miss - a.miss };
    list.sort(sorts[S.repSort] || sorts.recent);
    const chips = [['recent', 'Newest'], ['acc', 'Best acc'], ['miss', 'Most misses']]
      .map(([v, l]) => '<button class="chip' + (S.repSort === v ? ' on' : '') + '" data-sort="' + v + '">' + l + '</button>').join('');
    let h = '<div class="phead"><h1>Replays</h1><span class="sub">' + list.length + ' plays · fails are saved too · click to open the analysis</span><span class="sp"></span><div class="row">' + chips + '</div></div>';
    if (!list.length) h += emptyBox(S.q ? 'Nothing found' : 'No replays yet', S.q ? 'Try another search.' : 'Play a map in osu!.');
    else h += rowHead + '<div class="rows stagger">' + list.slice(0, 400).map((e, i) => rowHtml(e, Math.min(i, 20))).join('') + '</div>';
    el.innerHTML = h;
    for (const b of el.querySelectorAll('.chip[data-sort]')) b.onclick = () => {
      S.repSort = b.dataset.sort;
      renderReplays();
    };
    bindRows(el);
    U.loadCovers(el);
  }

  // -------------------------------------------------------- replay detail
  async function openReplay(id, seek) {
    let e = S.byId.get(id);
    if (!e) {
      await refresh();
      e = S.byId.get(id);
    }
    if (!e) return U.toast('Replay not found');
    show('replay', { keep: true });
    await RV.open(e, seek);
  }
  RV.onError = (msg) => {
    U.toast(msg);
    if (S.view === 'replay') RV.onBack();
  };
  RV.onLoaded = (e, rep, replay) => {
    if (rep) {
      const L = (rep.check && rep.check.lazer) || {};
      const h = rep.replayHeader || {};
      const rank = U.gradeOf({ rank: h.lazer && h.lazer.rank, n300: L.great || 0, n100: L.ok || 0, n50: L.meh || 0, miss: L.miss || 0, mods: rep.meta.mods });
      sendPresence('replay', { title: rep.meta.title, diff: rep.meta.diff, acc: rep.meta.acc, miss: L.miss != null ? L.miss : null, combo: rep.meta.combo, setId: (e && e.setId) || 0, beatmapId: (e && e.beatmapId) || 0,
        rank, maxCombo: rep._maxCombo || 0, hits: [L.great || 0, L.ok || 0, L.meh || 0, L.miss || 0] });
    }
    if (!e || !e.id || sumOf(e)) return;
    try {
      const map = { title: rep.meta.title, artist: rep.meta.artist, diffName: rep.meta.diff, creator: rep.meta.creator, timingPoints: [], cs: rep.proc.cs, ar: rep.proc.ar, od: rep.meta.od, hp: 5 };
      const s = makeSummary(e, rep, replay, map);
      S.sums[e.id] = s;
      api.putSummaries([s]);
    } catch (err) {
      /* the background queue will do it */
    }
  };

  // ------------------------------------------------------------ chrome
  function bindChrome() {
    U.hydrate(document);
    for (const t of document.querySelectorAll('.tab')) t.onclick = () => show(t.dataset.v);
    let qt = null;
    $('q').addEventListener('input', () => {
      clearTimeout(qt);
      qt = setTimeout(() => {
        S.q = $('q').value.trim().toLowerCase();
        if (S.view === 'replays' || S.view === 'progress' || S.view === 'maps') render(S.view);
        else show('maps');
      }, 140);
    });
    if (api && api.repoInfo) {
      api.repoInfo().then((r) => {
        const b = $('ghStars');
        if (!r || r.stars === null || r.stars === undefined) b.style.display = 'none';
        else b.querySelector('b').textContent = r.stars >= 1000 ? (r.stars / 1000).toFixed(1) + 'k' : String(r.stars);
      });
    }
    $('ghBtn').onclick = () => api && api.openUrl && api.openUrl('https://github.com/f1shyondrugs/osu-reviewer');
    $('hubGear').onclick = (e) => {
      e.stopPropagation();
      $('menu').classList.toggle('hidden');
    };
    document.addEventListener('click', (e) => {
      if (!$('menu').contains(e.target)) $('menu').classList.add('hidden');
    });
    $('optAuto').onchange = () => api && api.setAnaSettings({ autoAnalysis: $('optAuto').checked });
    $('optPp').onchange = () => {
      if (api) api.setAnaSettings({ ppOverlay: $('optPp').checked });
      $('ppPosRow').classList.toggle('hidden', !$('optPp').checked);
      U.toast($('optPp').checked ? 'PP counter shows while you play' : 'PP counter off');
    };
    $('optPpCorner').onchange = () => api && api.setAnaSettings({ ppCorner: $('optPpCorner').value });
    $('optDiscord').onchange = () => {
      if (api) api.setAnaSettings({ discord: $('optDiscord').checked });
      U.toast($('optDiscord').checked ? 'Discord status on' : 'Discord status off');
    };
    $('optOnline').onchange = () => {
      if (api) api.setAnaSettings({ onlineInfo: $('optOnline').checked });
      U.toast($('optOnline').checked ? 'Covers & star ratings will be loaded' : 'No more online requests');
    };
    $('recalc').onclick = () => {
      S.sums = {};
      S.done = 0;
      S.queue = [];
      enqueueMissing();
      $('menu').classList.add('hidden');
      U.toast('Re-analysing all replays');
    };
    window.addEventListener('resize', moveInd);
    // tab widths change once the font/icons are in place → keep the pill aligned
    if (window.ResizeObserver) new ResizeObserver(moveInd).observe($('tabs'));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(moveInd);
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (S.view === 'replay') RV.onBack();
      else if (S.view === 'map') show('maps');
    });
    // drag & drop of .osr files
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      depth++;
      $('drop').classList.remove('hidden');
    });
    window.addEventListener('dragleave', () => {
      if (--depth <= 0) $('drop').classList.add('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0;
      $('drop').classList.add('hidden');
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const hd = R.readHeader(bytes);
        const osu = api ? await api.loadMapByMd5(hd.beatmapMd5) : null;
        if (!osu) return U.toast('The beatmap of this replay is not installed.');
        const known = S.replays.find((x) => x.md5 === hd.beatmapMd5);
        show('replay', { keep: true });
        RV.loadBytes({ id: null, md5: hd.beatmapMd5, setId: known ? known.setId : 0 }, bytes, osu);
      } catch (err) {
        U.toast('Not a valid osu! replay file.');
      }
    });
  }

  async function boot() {
    bindChrome();
    show('live', { keep: true });
    if (!api) return;
    // listen right away: the main process may send "open" while we are still loading
    const early = [];
    let handleOpen = (d) => early.push(d);
    api.onAnaOpen((d) => handleOpen(d));
    S.init = await api.anaInit();
    $('optAuto').checked = !!(S.init && S.init.autoAnalysis);
    $('optPp').checked = !!(S.init && S.init.ppOverlay);
    $('optPpCorner').value = (S.init && S.init.ppCorner) || 'ml';
    $('ppPosRow').classList.toggle('hidden', !$('optPp').checked);
    $('optOnline').checked = !(S.init && S.init.onlineInfo === false);
    $('optDiscord').checked = !(S.init && S.init.discord === false);
    if (S.init && typeof S.init.testTip === 'number') RV.testTip = S.init.testTip;
    if (S.init && S.init.testOpts) RV.testOpts = true;
    S.sums = (await api.getSummaries()) || {};
    handleOpen = (d) => {
      const id = d && typeof d === 'object' ? d.id : d;
      const seek = d && typeof d === 'object' ? d.seek : undefined;
      if (id) openReplay(id, seek);
      else if (d && d.view) {
        // a new play switches to the live tab, but not away from a replay the user is reading right now
        if (d.view === 'live' && S.view === 'replay' && document.hasFocus()) return;
        show(d.view);
      }
    };
    api.onAnaNew(() => refresh());
    await refresh();
    for (const d of early.splice(0)) handleOpen(d);
    if (api.anaStats) setTimeout(() => api.anaStats({ hub: true, replays: S.replays.length, sums: Object.keys(S.sums).length, view: S.view }), 50);
    if (S.init && S.init.tour) tour();
  }

  // test hook (--ana-tour): visit every view once the summaries are ready, 3 s each
  function tour() {
    const steps = [
      () => show('live'),
      () => show('progress'),
      () => show('practice'),
      () => show('maps'),
      () => {
        const set = buildSets(false).sort((a, b) => b.plays.length - a.plays.length)[0];
        if (set) openSet(set.key);
      },
      () => show('replays'),
      () => {
        if (S.replays[0]) openReplay(S.replays[0].id);
      },
    ];
    const wait = () => {
      if (S.computing) return setTimeout(wait, 300);
      if (api.anaStats) api.anaStats({ tour: 'start', sums: Object.keys(S.sums).length });
      steps.forEach((f, i) => setTimeout(() => {
        f();
        if (api.anaStats) api.anaStats({ tour: i, view: S.view });
      }, i * 3000));
    };
    wait();
  }
  boot();
})();

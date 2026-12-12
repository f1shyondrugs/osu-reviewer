// Hub: navigation (Fortschritt / Maps / Replays / Map / Replay), per-replay summaries, progress over time.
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
  const SUMMARY_V = 1;

  const S = {
    replays: [], byId: new Map(), sums: {}, sets: new Map(), setReq: new Set(),
    view: 'progress', tab: 'progress', prev: 'progress', mapMd5: null,
    q: '', range: 'all', passedOnly: false, mapSort: 'recent', repSort: 'recent',
    queue: [], computing: false, done: 0, total: 0, init: null,
  };

  // ------------------------------------------------------------ routing
  function show(view, opt) {
    opt = opt || {};
    if (view !== 'replay' && view !== S.view && RV.pause) RV.pause();
    if (view === 'replay' && S.view !== 'replay') S.prev = S.view;
    S.view = view;
    if (['progress', 'maps', 'replays'].includes(view)) S.tab = view;
    if (view === 'map') S.tab = 'maps';
    for (const v of document.querySelectorAll('.view')) v.classList.toggle('on', v.id === 'v-' + view);
    for (const t of document.querySelectorAll('.tab')) t.classList.toggle('on', t.dataset.v === S.tab);
    moveInd();
    if (!opt.keep) render(view);
    if (view === 'replay' && RV.resize) requestAnimationFrame(() => RV.resize());
  }
  RV.active = () => S.view === 'replay';
  RV.onBack = () => show(S.prev && S.prev !== 'replay' ? S.prev : 'progress');
  function moveInd() {
    const on = document.querySelector('.tab.on');
    const ind = $('tabInd');
    if (!on) return;
    ind.style.width = on.offsetWidth + 'px';
    ind.style.transform = 'translateX(' + (on.offsetLeft - 4) + 'px)';
  }
  function render(view) {
    if (view === 'progress') renderProgress();
    else if (view === 'maps') renderMaps();
    else if (view === 'map') renderMap();
    else if (view === 'replays') renderReplays();
  }
  let rerenderT = null;
  function rerenderSoon() {
    clearTimeout(rerenderT);
    rerenderT = setTimeout(() => {
      if (S.view !== 'replay') render(S.view);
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
    if (S.view !== 'replay') render(S.view);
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
              const rep = A.analyze(map, replay);
              const s = makeSummary(e, rep, replay, map);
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
    if (S.computing && S.queue.length) {
      el.innerHTML = '<span class="spin"></span>Analysiere Replays ' + S.done + '/' + S.total;
    } else {
      const n = S.replays.length;
      el.innerHTML = n ? U.icon('disc-3') + n + ' Replays' : '';
    }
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
    const tp = map.timingPoints.find((t) => t.uninherited && t.beatLength > 0);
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
      if (sr) {
        el.outerHTML = U.starBadge(sr);
      }
    }
    for (const el of document.querySelectorAll('[data-status-set="' + setId + '"]')) {
      el.textContent = info.status || '';
      el.className = 'status-chip ' + (info.status || '');
      el.classList.remove('hidden');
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

  // filters
  function matches(e) {
    if (!S.q) return true;
    const s = (e.title + ' ' + e.artist + ' ' + e.version + ' ' + (e.creator || '')).toLowerCase();
    return S.q.split(/\s+/).every((w) => s.includes(w));
  }
  function inRange(e) {
    if (S.range === 'all') return true;
    const days = S.range === '7' ? 7 : 30;
    return e.date >= Date.now() - days * 86400000;
  }

  // groups by difficulty (md5)
  function groups() {
    const m = new Map();
    for (const e of S.replays) {
      if (!matches(e)) continue;
      let g = m.get(e.md5);
      if (!g) {
        g = { md5: e.md5, setId: e.setId, beatmapId: e.beatmapId, title: e.title, artist: e.artist, version: e.version, creator: e.creator, hasMap: e.hasMap, plays: [] };
        m.set(e.md5, g);
      }
      g.plays.push(e);
    }
    for (const g of m.values()) {
      g.plays.sort((a, b) => a.date - b.date);
      g.last = g.plays[g.plays.length - 1].date;
      const sums = g.plays.map(sumOf).filter(Boolean);
      const passed = sums.filter((s) => !s.failed);
      const pool = passed.length ? passed : sums;
      g.best = pool.length ? pool.reduce((a, b) => (b.acc > a.acc ? b : a)) : null;
      if (!g.best) {
        const e = g.plays.reduce((a, b) => (b.acc > a.acc ? b : a));
        g.best = { acc: e.acc, rank: U.gradeOf(e), failed: false };
      }
      g.sums = sums;
    }
    return [...m.values()];
  }

  // ------------------------------------------------------------ trends
  function mean(a) {
    return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  }
  function trend(vals, m) {
    if (vals.length < 6) return { cls: '', icon: 'minus', txt: 'zu wenig Daten' };
    const k = Math.max(3, Math.floor(vals.length / 3));
    const recent = vals.slice(-k);
    const before = vals.slice(Math.max(0, vals.length - 3 * k), vals.length - k);
    const f = m.better === 'zero' ? Math.abs : (v) => v;
    const mr = mean(recent.map(f));
    const mb = mean(before.map(f));
    const d = mr - mb;
    const rel = Math.abs(d) / Math.max(Math.abs(mb), 1e-9);
    if (Math.abs(d) < m.minAbs || (rel < 0.06 && Math.abs(mb) > 1e-6)) return { cls: '', icon: 'arrow-right', txt: 'stabil' };
    const good = m.better === 'up' ? d > 0 : d < 0;
    const amt = Math.abs(d).toFixed(m.dec || 0) + (m.unit || '');
    const how = m.better === 'zero' ? (d < 0 ? amt + ' näher' : amt + ' weiter weg') : U.signed(d, m.dec || 0) + (m.unit || '');
    return { cls: good ? 'better' : 'worse', icon: good ? 'trending-up' : 'trending-down', txt: (good ? 'besser' : 'schlechter') + ' · ' + how };
  }
  const trendChip = (t) => '<span class="trend ' + t.cls + '">' + U.icon(t.icon) + esc(t.txt) + '</span>';

  const METRICS = [
    { id: 'timing', title: 'Timing-Versatz', icon: 'timer', hint: 'Ø Abweichung pro Play · 0 = perfekt, + = zu spät, − = zu früh', get: (s) => s.timing && s.timing.mean,
      better: 'zero', dec: 1, unit: ' ms', fmt: (v) => U.signed(v, 1) + ' ms', axis: (v) => v.toFixed(0), zero: true, minSpan: 10, minAbs: 1.5, labels: ['zu spät', 'zu früh'], color: '#66ccff' },
    { id: 'ur', title: 'Unstable Rate', icon: 'activity', hint: 'Streuung deiner Klicks · niedriger = konstanter', get: (s) => s.timing && s.timing.ur,
      better: 'down', dec: 0, fmt: (v) => v.toFixed(0), minAbs: 5, color: '#c77dff' },
    { id: 'aim', title: 'Landepunkt bei Sprüngen', icon: 'crosshair', hint: 'in % des Kreisradius · + = Overflick (hinter der Mitte), − = zu kurz', get: (s) => s.aim && s.aim.along * 100,
      better: 'zero', dec: 0, unit: ' %', fmt: (v) => U.signed(v, 0) + ' %', axis: (v) => v.toFixed(0), zero: true, minSpan: 20, minAbs: 2, labels: ['Overflick', 'zu kurz'], color: '#ff66ab' },
    { id: 'acc', title: 'Genauigkeit', icon: 'target', hint: 'Accuracy pro Play', get: (s) => s.acc * 100, better: 'up', dec: 2, unit: ' %', fmt: (v) => v.toFixed(2) + ' %', axis: (v) => v.toFixed(0), minAbs: 0.3, color: '#b3d944' },
    { id: 'miss', title: 'Misses pro 100 Objekte', icon: 'circle-x', hint: 'bei Fails nur bis zur Fail-Stelle gezählt', get: (s) => s.missRate, better: 'down', dec: 1, fmt: (v) => v.toFixed(1), axis: (v) => v.toFixed(0), minAbs: 0.3, color: '#ff4b5c' },
    { id: 'breaks', title: 'Sliderbreaks pro 100 Slider', icon: 'spline', hint: 'zu früh losgelassen oder rausgerutscht', get: (s) => (s.sliders >= 5 ? s.breakRate : null), better: 'down', dec: 1, fmt: (v) => v.toFixed(1), axis: (v) => v.toFixed(0), minAbs: 0.3, color: '#ffcc22' },
  ];
  const CAUSE = {
    aim: 'Daneben geklickt', skipped: 'Note übersprungen', early: 'Viel zu früh', notelock: 'Notelock', late: 'Zu spät',
    noclick: 'Nicht geklickt', 'noclick-there': 'Nicht geklickt (Cursor war da)',
  };
  const TIPNAME = {
    overflick: 'Overflick', underaim: 'Zu kurz gezielt', corrected: 'Über das Ziel + zurück', aimmiss: 'Daneben geklickt', noclick: 'Nicht geklickt',
    earlymiss: 'Viel zu früh geklickt', latemiss: 'Zu spät geklickt', bias: 'Timing-Versatz', catbias: 'Timing Sprünge vs. Streams', keybias: 'Eine Taste langsamer',
    stamina: 'Zweite Hälfte ungenauer', sliderbreak: 'Sliderbreaks', sliderend: 'Sliderenden verpasst',
  };

  function series(sums, m) {
    return sums.map((s) => ({ s, y: m.get(s) })).filter((p) => p.y != null && isFinite(p.y)).map((p) => ({
      y: p.y, date: p.s.date, id: p.s.id, label: p.s.title + ' [' + p.s.version + ']',
    }));
  }
  const tipFor = (p) => {
    const s = S.sums[p.id];
    return '<b>' + esc(p.label) + '</b>' + (s ? U.grade(s.rank) + ' ' + U.pct(s.acc) + ' · ' : '') + esc(U.date(p.date));
  };
  function chartCard(m, sums, i, small) {
    const t = trend(series(sums, m).map((p) => p.y), m);
    return '<div class="card chartCard" style="--i:' + i + '"><div class="chartHead"><div><h3>' + U.icon(m.icon) + esc(m.title) + '</h3><div class="hint">' + esc(m.hint) + '</div></div>' +
      trendChip(t) + '</div><canvas data-metric="' + m.id + '"' + (small ? ' style="height:150px"' : '') + '></canvas></div>';
  }
  function mountCharts(root, sums, smooth) {
    for (const cv of root.querySelectorAll('canvas[data-metric]')) {
      const m = METRICS.find((x) => x.id === cv.dataset.metric);
      C.line(cv, { points: series(sums, m), smooth: smooth || 5, color: m.color, zero: m.zero, minSpan: m.minSpan, fmt: m.fmt, axis: m.axis, labels: m.labels, robust: true,
        tooltip: tipFor, onClick: (p) => openReplay(p.id) });
    }
  }

  // ----------------------------------------------------------- progress
  function renderProgress() {
    const el = $('v-progress');
    const all = S.replays.map(sumOf).filter(Boolean).filter((s) => inRange(s) && matches(s) && (!S.passedOnly || !s.failed)).sort((a, b) => a.date - b.date);
    const chips = (key, opts) => opts.map(([v, l]) => '<button class="chip' + (S[key] === v ? ' on' : '') + '" data-k="' + key + '" data-v="' + v + '">' + l + '</button>').join('');
    let h = '<h1>Fortschritt</h1><p class="sub">Wie sich Timing, Aim und Genauigkeit über deine Plays entwickeln. Jeder Punkt ist ein Play, die Linie der gleitende Durchschnitt. Punkt anklicken öffnet das Replay.</p>' +
      '<div class="row" style="margin-bottom:16px">' + chips('range', [['7', '7 Tage'], ['30', '30 Tage'], ['all', 'Alles']]) +
      '<button class="chip' + (S.passedOnly ? ' on' : '') + '" data-k="passedOnly">' + U.icon('check') + 'Nur bestandene</button>' +
      '<span class="mut" style="margin-left:6px">' + all.length + ' Plays' + (S.q ? ' · Filter: „' + esc(S.q) + '“' : '') + '</span></div>';
    if (!S.replays.length) {
      el.innerHTML = h + emptyBox('Noch keine Replays', 'Spiel eine Map in osu! – danach taucht sie hier auf.');
      bindChips(el);
      return;
    }
    if (!all.length) {
      el.innerHTML = h + emptyBox(S.computing ? 'Replays werden analysiert …' : 'Keine Plays im Zeitraum', S.computing ? 'Einen Moment, das passiert nur beim ersten Mal.' : 'Anderen Zeitraum wählen.');
      bindChips(el);
      return;
    }
    // hero tiles
    const tile = (m, label, i) => {
      const pts = series(all, m);
      const vals = pts.map((p) => p.y);
      const k = Math.max(1, Math.min(5, vals.length));
      const cur = vals.length ? mean(vals.slice(-k)) : NaN;
      const t = trend(vals, m);
      const dec = m.id === 'acc' ? 2 : m.id === 'ur' ? 0 : 1;
      const unit = m.id === 'timing' ? 'ms' : m.id === 'aim' ? '%' : m.id === 'acc' ? '%' : '';
      return '<div class="card tile" style="--i:' + i + '"><div class="k">' + U.icon(m.icon) + esc(label) + '</div>' +
        '<div class="v num"><span data-count="' + (isFinite(cur) ? cur.toFixed(dec) : 'x') + '" data-dec="' + dec + '"' + ((m.id === 'timing' || m.id === 'aim') && cur > 0 ? ' data-prefix="+"' : '') + '>–</span><small>' + unit + '</small></div>' +
        trendChip(t) + '<canvas data-spark="' + m.id + '"></canvas></div>';
    };
    h += '<div class="grid tiles stagger">' + tile(METRICS[0], 'Timing (letzte 5)', 0) + tile(METRICS[1], 'Konstanz · UR', 1) + tile(METRICS[2], 'Aim-Landepunkt', 2) + tile(METRICS[3], 'Genauigkeit', 3) + '</div>';
    h += '<div class="grid charts stagger">' + METRICS.map((m, i) => chartCard(m, all, i + 4)).join('') + '</div>';
    // aggregated mistakes
    const causes = {};
    const tips = {};
    for (const s of all) {
      for (const k of Object.keys(s.causes || {})) causes[k] = (causes[k] || 0) + s.causes[k];
      for (const t of s.tips || []) if (TIPNAME[t]) tips[t] = (tips[t] || 0) + 1;
    }
    const ck = Object.keys(causes).sort((a, b) => causes[b] - causes[a]);
    const tk = Object.keys(tips).sort((a, b) => tips[b] - tips[a]).slice(0, 6);
    const maxC = ck.length ? causes[ck[0]] : 1;
    h += '<div class="grid charts stagger" style="margin-top:14px">' +
      '<div class="card bars" style="--i:10"><h2>' + U.icon('circle-x') + 'Woran deine Misses liegen</h2>' +
      (ck.length ? ck.map((k) => '<div class="barRow"><span>' + esc(CAUSE[k] || k) + '</span><div class="track"><div class="fill" style="width:' + Math.round((100 * causes[k]) / maxC) + '%"></div></div><b class="num" style="text-align:right">' + causes[k] + '</b></div>').join('') : '<div class="mut">Keine Misses</div>') +
      '</div><div class="card bars" style="--i:11"><h2>' + U.icon('flame') + 'Was am häufigsten auffällt</h2>' +
      (tk.length ? tk.map((k) => '<div class="barRow"><span>' + esc(TIPNAME[k]) + '</span><div class="track"><div class="fill" style="width:' + Math.round((100 * tips[k]) / all.length) + '%"></div></div><b class="num" style="text-align:right">' + tips[k] + '/' + all.length + '</b></div>').join('') : '<div class="mut">Nichts Auffälliges</div>') +
      '</div></div>';
    // recent plays
    const recent = S.replays.filter((e) => matches(e)).slice(0, 6);
    h += '<h2 style="margin-top:22px">' + U.icon('history') + 'Letzte Plays</h2><div class="rows stagger">' + recent.map((e, i) => rowHtml(e, i)).join('') + '</div>';
    el.innerHTML = h;
    bindChips(el);
    bindRows(el);
    U.loadCovers(el);
    U.countUp(el);
    for (const cv of el.querySelectorAll('canvas[data-spark]')) {
      const m = METRICS.find((x) => x.id === cv.dataset.spark);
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
  function emptyBox(title, text) {
    return '<div class="empty"><div>' + U.icon('disc-3', 'big') + '<h1>' + esc(title) + '</h1><p class="sub">' + esc(text) + '</p></div></div>';
  }

  // -------------------------------------------------------------- rows
  function rowHtml(e, i) {
    const s = sumOf(e);
    const g = s ? s.rank : U.gradeOf(e);
    const ur = s && s.timing ? Math.round(s.timing.ur) : '–';
    return '<div class="rrow" data-id="' + e.id + '" style="--i:' + (i || 0) + '"><div class="thumb">' + U.coverImg(U.coverUrls(e, 'list@2x')) + '</div>' +
      '<div class="ti"><b>' + esc(e.title || 'Unbekannte Map') + '</b><span>' + starsHtml(e) + esc(e.version || '') + ' ' + U.mods(e.mods) + (s && s.failed ? '<span class="fail">FAIL' + (s.reach < 0.97 ? ' bei ' + Math.round(s.reach * 100) + ' %' : '') + '</span>' : '') + '</span></div>' +
      '<div class="c">' + U.grade(g) + '</div><div class="c"><b>' + U.pct(e.acc) + '</b><small>Acc</small></div>' +
      '<div class="c" style="color:' + (e.miss ? 'var(--miss)' : 'var(--good)') + '"><b>' + e.miss + '</b><small>Miss</small></div>' +
      '<div class="c"><b>' + e.combo + 'x</b><small>Combo</small></div><div class="c"><b>' + ur + '</b><small>UR</small></div>' +
      '<div class="c"><b style="font-weight:600">' + esc(U.ago(e.date)) + '</b><small>' + esc(U.date(e.date)) + '</small></div></div>';
  }
  function bindRows(el) {
    for (const r of el.querySelectorAll('.rrow[data-id]')) r.onclick = () => openReplay(r.dataset.id);
  }
  const rowHead = '<div class="rhead"><span></span><span>Map</span><span>Rang</span><span>Acc</span><span>Miss</span><span>Combo</span><span>UR</span><span>Gespielt</span></div>';

  // --------------------------------------------------------------- maps
  function renderMaps() {
    const el = $('v-maps');
    let gs = groups();
    const sorts = { recent: (a, b) => b.last - a.last, plays: (a, b) => b.plays.length - a.plays.length || b.last - a.last, title: (a, b) => a.title.localeCompare(b.title),
      stars: (a, b) => (starsFor(b) || 0) - (starsFor(a) || 0) };
    gs.sort(sorts[S.mapSort] || sorts.recent);
    const chips = [['recent', 'Zuletzt gespielt'], ['plays', 'Meiste Versuche'], ['stars', 'Sterne'], ['title', 'Titel']]
      .map(([v, l]) => '<button class="chip' + (S.mapSort === v ? ' on' : '') + '" data-sort="' + v + '">' + l + '</button>').join('');
    let h = '<h1>Maps</h1><p class="sub">' + gs.length + ' Difficulties, die du gespielt hast. Klick auf eine Map zeigt alle Versuche und deinen Fortschritt darauf.</p><div class="row" style="margin-bottom:16px">' + chips + '</div>';
    if (!gs.length) h += emptyBox(S.q ? 'Nichts gefunden' : 'Noch keine Maps', S.q ? 'Anderen Suchbegriff probieren.' : 'Spiel eine Map in osu!.');
    h += '<div class="grid mapGrid stagger">' + gs.map((g, i) => {
      const info = S.sets.get(g.setId);
      const accs = g.plays.map((e) => e.acc * 100);
      return '<div class="mcard" data-md5="' + g.md5 + '" style="--i:' + Math.min(i, 24) + '"><div class="cover">' + U.genCover(g.md5) + U.coverImg(U.coverUrls(g, 'card@2x')) +
        '<span class="status-chip ' + esc(info ? info.status : '') + (info && info.status ? '' : ' hidden') + '" data-status-set="' + g.setId + '">' + esc(info ? info.status : '') + '</span>' +
        '<div class="over"><div class="t">' + esc(g.title || 'Unbekannte Map') + '</div><div class="a">' + esc(g.artist) + (g.creator ? ' · gemappt von ' + esc(g.creator) : '') + '</div></div></div>' +
        '<div class="mbody"><div class="diffRow">' + starsHtml(g) + '<span class="dn">' + esc(g.version) + '</span></div>' +
        '<div class="mstats"><span title="Versuche">' + U.icon('history') + g.plays.length + '</span><span title="Bestes Ergebnis">' + U.grade(g.best.rank) + U.pct(g.best.acc) + '</span>' +
        '<span title="Zuletzt gespielt">' + U.icon('clock') + esc(U.ago(g.last)) + '</span>' + (accs.length > 1 ? '<canvas data-accs="' + accs.map((v) => v.toFixed(2)).join(',') + '"></canvas>' : '') + '</div></div></div>';
    }).join('') + '</div>';
    el.innerHTML = h;
    for (const b of el.querySelectorAll('.chip[data-sort]')) b.onclick = () => {
      S.mapSort = b.dataset.sort;
      renderMaps();
    };
    for (const c of el.querySelectorAll('.mcard')) c.onclick = () => openMap(c.dataset.md5);
    U.loadCovers(el);
    for (const cv of el.querySelectorAll('canvas[data-accs]')) C.spark(cv, cv.dataset.accs.split(',').map(Number), '#ff66ab');
  }
  function openMap(md5) {
    S.mapMd5 = md5;
    const g = groups().find((x) => x.md5 === md5) || null;
    if (g && g.setId > 0) ensureSet(g.setId);
    show('map');
  }

  // ---------------------------------------------------------- map detail
  function renderMap() {
    const el = $('v-map');
    const saveQ = S.q;
    S.q = '';
    const g = groups().find((x) => x.md5 === S.mapMd5);
    S.q = saveQ;
    if (!g) {
      el.innerHTML = emptyBox('Map nicht gefunden', '');
      return;
    }
    const bm = setBeatmap(g);
    const info = S.sets.get(g.setId);
    const sums = g.sums.slice().sort((a, b) => a.date - b.date);
    const any = sums[sums.length - 1];
    const base = bm ? { cs: bm.cs, ar: bm.ar, od: bm.od, hp: bm.hp, bpm: bm.bpm, length: bm.length } : any ? Object.assign({ bpm: any.bpm, length: any.length }, any.base) : null;
    const facts = base ? ['CS ' + (+base.cs).toFixed(1), 'AR ' + (+base.ar).toFixed(1), 'OD ' + (+base.od).toFixed(1), 'HP ' + (+base.hp).toFixed(1), Math.round(base.bpm) + ' BPM', U.dur(base.length * 1000)] : [];
    const urs = sums.filter((s) => s.timing).map((s) => s.timing.ur);
    const firstAcc = sums.length ? sums[0].acc : 0;
    const lastAcc = sums.length ? sums[sums.length - 1].acc : 0;
    let h = '<div class="hero">' + U.coverImg(U.coverUrls(g, 'cover@2x')) + '<div class="back"><button class="btn" id="mapBack">' + U.icon('arrow-left') + ' Maps</button></div>' +
      '<div class="in"><div><h1>' + esc(g.title) + '</h1><div class="a">' + esc(g.artist) + (g.creator ? ' · gemappt von <b>' + esc(g.creator) + '</b>' : '') + '</div>' +
      '<div class="facts">' + starsHtml(g) + '<span class="fact">' + esc(g.version) + '</span>' + (info && info.status ? '<span class="fact" style="text-transform:capitalize">' + esc(info.status) + '</span>' : '') +
      facts.map((f) => '<span class="fact">' + esc(f) + '</span>').join('') + '</div></div></div></div>';
    h += '<div class="grid mapTiles stagger">' +
      '<div class="card tile" style="--i:0"><div class="k">' + U.icon('history') + 'Versuche</div><div class="v"><span data-count="' + g.plays.length + '">0</span></div><span class="mut">' + sums.filter((s) => !s.failed).length + ' bestanden</span></div>' +
      '<div class="card tile" style="--i:1"><div class="k">' + U.icon('trophy') + 'Bestes Ergebnis</div><div class="v">' + U.grade(g.best.rank, true) + ' <span data-count="' + (g.best.acc * 100).toFixed(2) + '" data-dec="2">0</span><small>%</small></div></div>' +
      '<div class="card tile" style="--i:2"><div class="k">' + U.icon('target') + 'Acc erster → letzter</div><div class="v num" style="font-size:22px">' + U.pct(firstAcc) + ' → ' + U.pct(lastAcc) + '</div>' +
      (sums.length > 1 ? '<span class="trend ' + (lastAcc > firstAcc + 0.003 ? 'better' : lastAcc < firstAcc - 0.003 ? 'worse' : '') + '">' + U.icon(lastAcc >= firstAcc ? 'trending-up' : 'trending-down') + U.signed((lastAcc - firstAcc) * 100, 2) + ' %</span>' : '') + '</div>' +
      '<div class="card tile" style="--i:3"><div class="k">' + U.icon('activity') + 'Ø Unstable Rate</div><div class="v"><span data-count="' + (urs.length ? mean(urs).toFixed(0) : 'x') + '">–</span></div></div></div>';
    // heat strip
    if (sums.length) {
      h += '<div class="card" style="margin-bottom:14px;animation:rise .5s var(--ease) both"><h2>' + U.icon('map') + 'Wo du auf dieser Map Fehler machst</h2>' +
        '<div class="hint mut" style="margin:-4px 0 10px">Über alle ' + sums.length + ' Versuche: je röter, desto mehr Misses, 50er/100er und Sliderbreaks pro Versuch. Klick springt ins letzte Replay an diese Stelle.</div>' +
        '<div class="heat"><canvas id="heatCv"></canvas></div><div class="heatAxis"><span>0:00</span><span>' + U.dur((any.last - any.first) / (any.rate || 1)) + '</span></div></div>';
      h += '<div class="grid charts stagger">' + ['acc', 'miss', 'ur', 'timing'].map((id, i) => chartCard(METRICS.find((m) => m.id === id), sums, i + 4, true)).join('') + '</div>';
    } else {
      h += emptyBox('Noch nicht ausgewertet', S.computing ? 'Die Replays werden gerade analysiert …' : 'Die Beatmap-Datei fehlt.');
    }
    h += '<h2 style="margin-top:22px">' + U.icon('list') + 'Alle Versuche</h2>' + rowHead + '<div class="rows stagger">' + g.plays.slice().reverse().map((e, i) => rowHtml(e, i)).join('') + '</div>';
    el.innerHTML = h;
    el.scrollTop = 0;
    $('mapBack').onclick = () => show('maps');
    bindRows(el);
    U.loadCovers(el);
    U.countUp(el);
    if (sums.length) {
      mountCharts(el, sums, 3);
      drawHeat(sums, g);
    }
  }
  function drawHeat(sums, g) {
    const cv = $('heatCv');
    const bins = 60;
    const err = new Array(bins).fill(0);
    const cnt = new Array(bins).fill(0);
    for (const s of sums) {
      const reachBin = Math.floor(((s.reachT - s.first) / Math.max(1, s.last - s.first)) * bins);
      for (let b = 0; b < bins; b++) {
        if (b > reachBin) break;
        err[b] += s.heat[b] || 0;
        cnt[b]++;
      }
    }
    const val = err.map((e, b) => (cnt[b] ? e / cnt[b] : 0));
    const mx = Math.max(0.5, ...val);
    const start = performance.now();
    const draw = (now) => {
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
        const hue = 333 + 27 * v; // pink -> red
        ctx.fillStyle = cnt[b] ? 'hsla(' + hue + ',90%,' + (20 + 42 * v) + '%,' + (0.25 + 0.75 * v) + ')' : 'rgba(255,255,255,0.03)';
        const bh = Math.max(3, v * (h - 6));
        ctx.fillRect(b * bw + 1, h - bh, bw - 2, bh);
      }
      if (k < 1) requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    const any = sums[sums.length - 1];
    const timeOf = (b) => any.first + ((any.last - any.first) * b) / bins;
    cv.onmousemove = (e) => {
      const r = cv.getBoundingClientRect();
      const b = Math.max(0, Math.min(bins - 1, Math.floor(((e.clientX - r.left) / r.width) * bins)));
      const rate = any.rate || 1;
      const tipEl = document.querySelector('.tooltip') || document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tooltip' }));
      tipEl.innerHTML = '<b>' + U.dur((timeOf(b) - any.first) / rate) + ' – ' + U.dur((timeOf(b + 1) - any.first) / rate) + '</b>' +
        (cnt[b] ? 'Ø ' + val[b].toFixed(2) + ' Fehlerpunkte pro Versuch · ' + cnt[b] + ' Versuche bis hier' : 'Noch nie bis hierhin gekommen');
      tipEl.style.opacity = '1';
      tipEl.style.left = e.clientX + 14 + 'px';
      tipEl.style.top = e.clientY - 60 + 'px';
    };
    cv.onmouseleave = () => {
      const t = document.querySelector('.tooltip');
      if (t) t.style.opacity = '0';
    };
    cv.onclick = (e) => {
      const r = cv.getBoundingClientRect();
      const b = Math.floor(((e.clientX - r.left) / r.width) * bins);
      const latest = g.plays[g.plays.length - 1];
      openReplay(latest.id, timeOf(b) - 500);
    };
  }

  // ------------------------------------------------------------ replays
  function renderReplays() {
    const el = $('v-replays');
    const list = S.replays.filter(matches);
    const sorts = { recent: (a, b) => b.date - a.date, acc: (a, b) => b.acc - a.acc, miss: (a, b) => b.miss - a.miss };
    list.sort(sorts[S.repSort] || sorts.recent);
    const chips = [['recent', 'Neueste'], ['acc', 'Beste Acc'], ['miss', 'Meiste Misses']]
      .map(([v, l]) => '<button class="chip' + (S.repSort === v ? ' on' : '') + '" data-sort="' + v + '">' + l + '</button>').join('');
    let h = '<h1>Replays</h1><p class="sub">' + list.length + ' Plays · auch Fails werden gespeichert. Klick öffnet die Analyse.</p><div class="row" style="margin-bottom:14px">' + chips + '</div>';
    if (!list.length) h += emptyBox(S.q ? 'Nichts gefunden' : 'Noch keine Replays', S.q ? 'Anderen Suchbegriff probieren.' : 'Spiel eine Map in osu!.');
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
    if (!e) return U.toast('Replay nicht gefunden');
    show('replay', { keep: true });
    await RV.open(e, seek);
  }
  RV.onError = (msg) => {
    U.toast(msg);
    if (S.view === 'replay') RV.onBack();
  };
  RV.onLoaded = (e, rep, replay) => {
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
        if (S.view === 'replay' || S.view === 'map') show(S.tab === 'replays' ? 'replays' : 'maps');
        else render(S.view);
      }, 140);
    });
    $('gear').onclick = (e) => {
      e.stopPropagation();
      $('menu').classList.toggle('hidden');
    };
    document.addEventListener('click', (e) => {
      if (!$('menu').contains(e.target)) $('menu').classList.add('hidden');
    });
    $('optAuto').onchange = () => api && api.setAnaSettings({ autoAnalysis: $('optAuto').checked });
    $('optOnline').onchange = () => {
      if (api) api.setAnaSettings({ onlineInfo: $('optOnline').checked });
      U.toast($('optOnline').checked ? 'Cover & Sterne werden geladen' : 'Keine Online-Anfragen mehr');
    };
    $('recalc').onclick = () => {
      S.sums = {};
      S.done = 0;
      S.queue = [];
      enqueueMissing();
      $('menu').classList.add('hidden');
      U.toast('Replays werden neu analysiert');
    };
    window.addEventListener('resize', moveInd);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && S.view === 'replay') RV.onBack();
      else if (e.key === 'Escape' && S.view === 'map') show('maps');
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
        if (!osu) return U.toast('Die Beatmap zu diesem Replay ist nicht installiert.');
        const known = S.replays.find((x) => x.md5 === hd.beatmapMd5);
        show('replay', { keep: true });
        RV.loadBytes({ id: null, md5: hd.beatmapMd5, setId: known ? known.setId : 0 }, bytes, osu);
      } catch (err) {
        U.toast('Keine gültige osu!-Replay-Datei.');
      }
    });
  }

  async function boot() {
    bindChrome();
    show('progress', { keep: true });
    if (!api) return;
    S.init = await api.anaInit();
    $('optAuto').checked = !!(S.init && S.init.autoAnalysis);
    $('optOnline').checked = !(S.init && S.init.onlineInfo === false);
    if (S.init && typeof S.init.testTip === 'number') RV.testTip = S.init.testTip;
    S.sums = (await api.getSummaries()) || {};
    api.onAnaOpen((d) => {
      const id = d && typeof d === 'object' ? d.id : d;
      const seek = d && typeof d === 'object' ? d.seek : undefined;
      if (id) openReplay(id, seek);
      else if (d && d.view) show(d.view);
    });
    api.onAnaNew(() => refresh());
    await refresh();
    status();
    if (api.anaStats) {
      setTimeout(() => api.anaStats({ hub: true, replays: S.replays.length, sums: Object.keys(S.sums).length, view: S.view }), 50);
    }
    if (S.init && S.init.tour) tour();
  }

  // test hook (--ana-tour): visit every view once the summaries are ready, 3 s each
  function tour() {
    const steps = [
      () => show('progress'),
      () => show('maps'),
      () => {
        const g = groups().sort((a, b) => b.plays.length - a.plays.length)[0];
        if (g) openMap(g.md5);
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

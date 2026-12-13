// Replay detail view (inside the hub): coaching tips, replay viewer with your cursor, charts.
// Exposes window.ReplayView; navigation/lists live in ui/hub.js.
(function () {
  'use strict';
  const P = window.OsuParser;
  const R = window.OsuReplay;
  const A = window.OsuAnalysis;
  const api = window.trainer || null;
  const $ = (id) => document.getElementById(id);
  window.addEventListener('error', (e) => {
    if (api && api.anaStats) api.anaStats({ error: String(e.message), at: String(e.filename).split('/').pop() + ':' + e.lineno });
  });
  window.addEventListener('unhandledrejection', (e) => {
    if (api && api.anaStats) api.anaStats({ error: String(e.reason && e.reason.message ? e.reason.message : e.reason) });
  });
  const COL = { great: '#66ccff', ok: '#b3d944', meh: '#ffcc22', miss: '#ff4b5c', brk: '#c77dff', acc: '#ff66ab', mut: '#8a7f86', line: '#3a2f36' };
  const UI = window.UI;
  const TIP_ICON = {
    overflick: 'arrow-up-right', underaim: 'arrow-down-right', corrected: 'route', aimmiss: 'crosshair', noclick: 'hand', earlymiss: 'rewind',
    latemiss: 'fast-forward', bias: 'timer', catbias: 'zap', keybias: 'keyboard', stamina: 'activity', sliderbreak: 'spline', sliderend: 'circle-x',
    sections: 'map', relax: 'info', autopilot: 'info',
  };
  const CAUSE = {
    aim: 'Clicked next to it', skipped: 'Skipped a note', early: 'Way too early', notelock: 'Notelock', late: 'Too late',
    noclick: 'Not clicked', 'noclick-there': 'Not clicked (cursor was there)',
  };
  const RESLABEL = { great: '300', ok: '100', meh: '50', miss: 'Miss' };
  const SLIDER_WHY = {
    released: 'Let go of the key too early', slipped: 'Cursor slipped off the slider ball', 'wrong-key': 'Held the wrong key', 'late-head': 'Slider started too late',
  };
  // viewer options (gear popover), remembered between sessions
  const OPT_KEY = 'rv-opts-v1';
  const opts = Object.assign({
    music: true, vol: 0.6, clicks: false, clickVol: 0.5, hits: false, bg: true, dim: 0.78, ideal: true, trail: true, hud: true,
    lead: 1.5, rewind: true, auto: false, level: 'miss', walkZoom: true,
  }, (() => {
    try {
      return JSON.parse(localStorage.getItem(OPT_KEY) || '{}');
    } catch (e) {
      return {};
    }
  })());
  const saveOpts = () => {
    try {
      localStorage.setItem(OPT_KEY, JSON.stringify(opts));
    } catch (e) {
      /* ignore */
    }
  };

  let rep = null; // analysis report
  let entry = null; // library entry of the open replay (cover, ids)
  const RV = (window.ReplayView = { onLoaded: null, onError: null, active: () => false, rep: () => rep });
  let t = 0; // map time of the viewer
  let playing = false;
  let speed = 1;
  let stopAt = null;
  let focus = null; // { t, until } highlighted moment
  let activeTip = null;
  let errors = []; // mistakes for prev/next: { t (moment), at (object time), o, ev, kind }
  let allMistakes = [];
  let walk = null; // mistake walkthrough: { m, phase: lead|rewind|freeze, end, from, ts0, frozenAt }
  let countdown = null; // { b: beat length, first } when the map has a countdown
  let prevT = 0; // map time of the previous frame (sounds)
  let lastTs = 0;
  let testTip = null;
  const tmp = [0, 0];

  const fmt = (ms) => A.fmtTime(ms);
  const fmtS = (ms) => {
    const s = Math.max(0, ms) / 1000;
    return Math.floor(s / 60) + ':' + (s % 60).toFixed(1).padStart(4, '0');
  };
  const sign = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d || 0);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // ------------------------------------------------------------ loading
  // e: library entry ({ id, md5, setId, ... }); returns true when loaded
  RV.open = async (e, seek) => {
    if (!api || !e) return false;
    const res = await api.loadReplay(e.id);
    if (!res || !res.ok) return showEmpty('Could not load the replay.');
    if (!res.osu) return showEmpty('The beatmap of this replay is not installed (anymore).');
    try {
      return load(e, res.osr, res.osu, seek);
    } catch (err) {
      return showEmpty('Analysis failed: ' + (err && err.message));
    }
  };
  RV.loadBytes = (e, bytes, osu) => {
    try {
      return load(e, bytes, osu);
    } catch (err) {
      return showEmpty('Analysis failed: ' + (err && err.message));
    }
  };

  function load(e, osrBytes, osuText, seek) {
    const replay = R.parseOsr(osrBytes);
    const map = P.parseOsu(osuText);
    if (map.mode !== 0) return showEmpty('Only osu!standard maps can be analysed.');
    rep = A.analyze(map, replay);
    rep.replayHeader = replay;
    entry = e;
    allMistakes = [];
    const objOf = new Map(rep.objects.map((o) => [o.i, o]));
    for (const o of rep.objects) {
      if (!o.res || o.res === 'great') continue;
      allMistakes.push({ t: o.press && (o.res !== 'miss' || o.cause === 'aim' || o.cause === 'early' || o.cause === 'notelock' || o.cause === 'skipped') ? o.press.t : o.t, at: o.t, o, kind: o.res });
    }
    for (const ev of rep.sliderEvents) allMistakes.push({ t: ev.t, at: ev.t, o: objOf.get(ev.obj), ev, kind: ev.kind === 'tail' ? 'tail' : 'break' });
    allMistakes.sort((a, b) => a.t - b.t);
    filterMistakes();
    walk = null;
    // countdown before the first note (General: Countdown 0 none, 1 normal, 2 half, 3 double; default 1)
    const cdType = map.general && map.general.Countdown !== undefined ? parseInt(map.general.Countdown, 10) : 1;
    const tp = (map.timingPoints || []).find((x) => x.uninherited !== false && x.beatLength > 0);
    countdown = null;
    if (cdType > 0 && tp) {
      const b = tp.beatLength * (cdType === 2 ? 2 : cdType === 3 ? 0.5 : 1);
      const first = rep.proc.firstTime;
      if (first - 4 * b > -500) countdown = { b, first };
    }
    loadMedia(e);
    activeTip = null;
    playing = false;
    stopAt = null;
    focus = null;
    t = typeof seek === 'number' ? seek : rep.proc.firstTime - 1000;
    renderHeader();
    renderTips();
    renderCharts();
    resize();
    if (api && api.anaStats) {
      api.anaStats({
        loaded: true, title: rep.meta.title, objects: rep.meta.objects, tips: rep.tips.map((x) => x.id), check: rep.check,
        timing: { mean: +rep.timing.mean.toFixed(2), ur: Math.round(rep.timing.ur) }, aim: { n: rep.aim.n, meanAlong: +rep.aim.meanAlong.toFixed(2) },
        frames: rep.frames.n, viewer: [VW, VH],
      });
    }
    if (RV.testTip != null) {
      const withEx = rep.tips.filter((x) => x.examples.length);
      const tip = withEx[Math.min(RV.testTip, withEx.length - 1)];
      const el = tip ? document.querySelectorAll('#tips .tip')[rep.tips.indexOf(tip)] : null;
      if (el) setTimeout(() => el.click(), 400);
    }
    if (RV.testOpts) setTimeout(() => $('rvOpts').classList.remove('hidden'), 300);
    if (RV.onLoaded) RV.onLoaded(e, rep, replay);
    return true;
  }

  function showEmpty(msg) {
    if (api && api.anaStats) api.anaStats({ loaded: false, msg });
    if (RV.onError) RV.onError(msg);
    return false;
  }

  // ------------------------------------------------------------- header
  function renderHeader() {
    const m = rep.meta;
    rep._maxCombo = (rep.events || []).length; // every judgement can add one combo
    const c = rep.check.lazer;
    const h = rep.replayHeader;
    const grade = UI.gradeOf({ rank: h.lazer && h.lazer.rank, n300: c.great, n100: c.ok, n50: c.meh, miss: c.miss, mods: m.mods });
    const e = entry || { md5: h.beatmapMd5, setId: 0 };
    $('rvHero').innerHTML = '<div class="bg">' + UI.coverImg(UI.coverUrls(e, 'cover@2x')) + '</div>' +
      '<div class="in"><div class="back"><button class="btn" id="rvBack">' + UI.icon('arrow-left') + ' Back</button></div>' +
      UI.grade(grade, true) +
      '<div class="ttl"><b>' + esc(m.title) + ' <span class="mut" style="display:inline;font-weight:600">[' + esc(m.diff) + ']</span></b>' +
      '<span>' + esc(m.artist) + ' · ' + UI.icon('user') + esc(m.creator) + ' · ' + UI.icon('calendar') + esc(UI.date(m.date)) + ' ' + UI.mods(m.mods) + '</span></div>' +
      '<div class="judg"><span style="color:var(--fg)"><small>Acc</small><i data-count="' + (m.acc * 100).toFixed(2) + '" data-dec="2" data-suffix="%"></i></span>' +
      '<span><small>Combo</small>' + m.combo + 'x<em class="of">/' + (rep._maxCombo || '?') + '</em></span><span style="color:var(--great)"><small>300</small>' + c.great + '</span>' +
      '<span style="color:var(--ok)"><small>100</small>' + c.ok + '</span><span style="color:var(--meh)"><small>50</small>' + c.meh + '</span>' +
      '<span style="color:var(--miss)"><small>Miss</small>' + c.miss + '</span></div></div>';
    UI.loadCovers($('rvHero'));
    UI.countUp($('rvHero'));
    $('rvBack').onclick = () => RV.onBack && RV.onBack();
  }

  // --------------------------------------------------------------- tips
  function renderTips() {
    const box = $('tips');
    box.innerHTML = '<h2>' + UI.icon('flame') + 'Biggest problems</h2>';
    const tips = rep.tips;
    if (!tips.length) box.innerHTML += '<div class="tip top"><div class="hd"><span class="ico">' + UI.icon('check') + '</span><span class="tt">No notable mistakes</span></div><div class="tx">Clean play – keep it up.</div></div>';
    tips.forEach((tip, i) => {
      const el = document.createElement('div');
      el.className = 'tip' + (i === 0 ? ' top' : '');
      el.style.setProperty('--i', i);
      el.innerHTML = '<div class="hd"><span class="ico">' + UI.icon(TIP_ICON[tip.id] || 'info') + '</span><span class="tt">' + esc(tip.title) + '</span></div><div class="tx">' + esc(tip.text) + '</div>' +
        (tip.examples.length ? '<div class="ex"><button data-d="-1">' + UI.icon('chevron-left') + '</button><span>' + UI.icon('play') + ' Example <b>1</b>/' + tip.examples.length + '</span><button data-d="1">' + UI.icon('chevron-right') + '</button></div>' : '');
      tip.idx = 0;
      el.addEventListener('click', (ev) => {
        if (!tip.examples.length) return;
        const b = ev.target.closest('button');
        if (b) tip.idx = (tip.idx + parseInt(b.dataset.d, 10) + tip.examples.length) % tip.examples.length;
        for (const x of box.querySelectorAll('.tip.active')) x.classList.remove('active');
        el.classList.add('active');
        activeTip = tip;
        const lab = el.querySelector('.ex b');
        if (lab) lab.textContent = String(tip.idx + 1);
        showMoment(tip.examples[tip.idx]);
      });
      box.appendChild(el);
    });
  }

  // which mistakes N/P step through (gear menu)
  function filterMistakes() {
    const keep = { miss: ['miss', 'break'], meh: ['miss', 'break', 'meh', 'tail'], all: ['miss', 'break', 'meh', 'tail', 'ok'] }[opts.level] || ['miss', 'break'];
    errors = allMistakes.filter((m) => keep.includes(m.kind));
    const c = $('mCnt');
    if (c) c.textContent = String(errors.length);
  }
  // mistake walkthrough: play the lead-in, then rewind to the exact moment and freeze with an explanation
  function startWalk(m) {
    const rate = rep.meta.rate;
    // the lead-up starts from your normal view: undo the zoom of the previous mistake
    restoreZoom();
    walk = { m, phase: 'lead', end: m.t + (opts.rewind ? 320 : 0) * rate };
    t = m.t - opts.lead * 1000 * rate;
    stopAt = null;
    focus = { t: m.at };
    playing = true; // at the speed you picked
    const k = errors.indexOf(m);
    if ($('mIdx')) $('mIdx').textContent = k >= 0 ? String(k + 1) : '–';
  }
  function endWalk() {
    if (!walk) return;
    walk = null;
    restoreZoom();
  }
  function showMoment(time) {
    let best = null;
    for (const m of allMistakes) if (!best || Math.abs(m.at - time) < Math.abs(best.at - time)) best = m;
    if (!best || Math.abs(best.at - time) > 5) best = { t: time, at: time, o: rep.objects.find((q) => Math.abs(q.t - time) < 1) || null, kind: 'moment' };
    startWalk(best);
  }

  // ------------------------------------------------------------- charts
  function renderCharts() {
    const box = $('charts');
    const m = rep.meta;
    const Am = rep.aim;
    const T = rep.timing;
    const r = m.radius;
    let verdict;
    let cls;
    const tStat = Am.sdAlong > 0 ? Am.meanAlong / (Am.sdAlong / Math.sqrt(Am.n)) : 0;
    if (m.mods.includes('AP')) {
      verdict = 'Autopilot – aim not rated';
      cls = '';
    } else if (Am.n < 6) {
      verdict = 'Not enough jumps to tell';
      cls = '';
    } else if (Am.meanAlong >= 0.12 * r && tStat >= 2.5) {
      verdict = 'Yes – you overflick (avg ' + sign(Am.meanAlong) + ' px)';
      cls = 'bad';
    } else if (Am.meanAlong <= -0.12 * r && tStat <= -2.5) {
      verdict = 'No – rather too short (avg ' + sign(Am.meanAlong) + ' px)';
      cls = 'warn';
    } else {
      verdict = 'No – you land centred on average (avg ' + sign(Am.meanAlong) + ' px)';
      cls = 'good';
    }
    const pct = (a) => (Am.n ? Math.round((100 * a) / Am.n) : 0) + ' %';
    const timingVerdict = m.mods.includes('RX') ? 'Relax – timing not rated' : (Math.abs(T.mean) < 3 ? 'Well centred' : 'Avg ' + Math.abs(T.mean).toFixed(1) + ' ms too ' + (T.mean > 0 ? 'late' : 'early'));
    const causes = Object.keys(rep.misses.causes).sort((a, b) => rep.misses.causes[b] - rep.misses.causes[a]);
    const maxCause = causes.length ? rep.misses.causes[causes[0]] : 1;
    const S = rep.sliders;
    const c = rep.check;
    const keysBoth = m.keysUsed[1] > 10 && m.keysUsed[2] > 10;
    box.innerHTML =
      '<div class="card" style="--i:0"><h2>' + UI.icon('crosshair') + 'Overflick?</h2><div class="verdict ' + cls + '">' + esc(verdict) + '</div>' +
      '<canvas id="cScatter" height="230"></canvas>' +
      '<div class="kv"><span>Jumps analysed</span><b>' + Am.n + '</b><span>Past the centre (too far)</span><b>' + pct(Am.over) + '</b>' +
      '<span>Before the centre (too short)</span><b>' + pct(Am.under) + '</b><span>Overshoot + correction</span><b>' + pct(Am.corrected) + '</b>' +
      '<span>Sideways spread</span><b>±' + Am.sdAcross.toFixed(0) + ' px</b></div></div>' +
      '<div class="card" style="--i:1"><h2>' + UI.icon('route') + 'By jump distance</h2><canvas id="cBins" height="120"></canvas>' +
      (Am.horiz.n >= 4 && Am.vert.n >= 4 ? '<div class="kv"><span>Horizontal (n=' + Am.horiz.n + ')</span><b>' + sign(Am.horiz.along) + ' px</b><span>Vertical (n=' + Am.vert.n + ')</span><b>' + sign(Am.vert.along) + ' px</b></div>' : '') + '</div>' +
      '<div class="card" style="--i:2"><h2>' + UI.icon('timer') + 'Timing</h2><div class="verdict">' + esc(timingVerdict) + '</div><canvas id="cHist" height="130"></canvas>' +
      '<div class="kv"><span>Unstable Rate</span><b>' + T.ur.toFixed(0) + '</b><span>Early / late</span><b>' + T.early + ' / ' + T.late + '</b>' +
      (T.byCat.jump.n >= 5 ? '<span>Jumps avg</span><b>' + sign(T.byCat.jump.mean, 1) + ' ms</b>' : '') +
      (T.byCat.stream.n >= 5 ? '<span>Streams avg</span><b>' + sign(T.byCat.stream.mean, 1) + ' ms</b>' : '') +
      (keysBoth ? '<span>Left key avg</span><b>' + sign(T.byKey[1].mean, 1) + ' ms</b><span>Right key avg</span><b>' + sign(T.byKey[2].mean, 1) + ' ms</b>' : '<span>Keys</span><b>only one used</b>') +
      '</div></div>' +
      '<div class="card" style="--i:3"><h2>' + UI.icon('circle-x') + 'Misses (' + rep.misses.n + ')</h2>' +
      (causes.length ? causes.map((k) => '<div class="kv"><span>' + esc(CAUSE[k] || k) + '</span><b>' + rep.misses.causes[k] + '</b></div><div class="bar"><i style="width:' + Math.round((100 * rep.misses.causes[k]) / maxCause) + '%"></i></div>').join('') : '<div class="mut">No misses – nice!</div>') +
      '</div>' +
      '<div class="card" style="--i:4"><h2>' + UI.icon('spline') + 'Slider (' + S.count + ')</h2><div class="kv"><span>Slider breaks</span><b>' + S.breaks + '</b><span>… released early</span><b>' + S.released + '</b>' +
      '<span>… slipped out</span><b>' + S.slipped + '</b><span>Missed slider ends</span><b>' + S.tailMiss + '</b></div></div>' +
      '<div class="card mut" style="--i:5" title="Die Analyse spielt dein Replay mit den Regeln von osu!lazer nach. Hier der Vergleich mit lazers eigenem Ergebnis.">' +
      '<h2>' + UI.icon('check') + 'Check against osu!</h2>300/100/50/miss by osu!: ' + c.lazer.great + '/' + c.lazer.ok + '/' + c.lazer.meh + '/' + c.lazer.miss +
      '<br>Recalculated: ' + c.sim.great + '/' + c.sim.ok + '/' + c.sim.meh + '/' + c.sim.miss + (c.spinners ? ' (' + c.spinners + ' spinner not rated)' : '') + '</div>';
    drawScatter();
    drawBins();
    drawHist();
  }

  function prepCanvas(cv) {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth;
    if (!cv.dataset.h) cv.dataset.h = cv.getAttribute('height');
    const h = parseInt(cv.dataset.h, 10);
    cv.style.height = h + 'px';
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
  }

  let scatterPts = [];
  function drawScatter() {
    const cv = $('cScatter');
    if (!cv) return;
    const { g, w, h } = prepCanvas(cv);
    const r = rep.meta.radius;
    const range = 2.2 * r;
    const s = Math.min(w, h * 1.4) / (2 * range);
    const cx = w / 2;
    const cy = h / 2;
    g.fillStyle = '#0b0c14';
    g.fillRect(0, 0, w, h);
    // hit circle + zones
    g.strokeStyle = '#3a3f5c';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(cx, cy, r * s, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.03)';
    g.fill();
    g.strokeStyle = '#262a3d';
    g.beginPath();
    g.moveTo(0, cy);
    g.lineTo(w, cy);
    g.moveTo(cx, 0);
    g.lineTo(cx, h);
    g.stroke();
    g.fillStyle = COL.mut;
    g.font = '11px Segoe UI';
    g.textAlign = 'left';
    g.fillText('← too short', 6, h - 8);
    g.textAlign = 'right';
    g.fillText('too far →', w - 6, h - 8);
    g.textAlign = 'center';
    g.fillText('jump direction →', cx, 13);
    scatterPts = [];
    for (const o of rep.objects) {
      if (o.cat !== 'jump' || !o.aim) continue;
      const x = cx + Math.max(-range, Math.min(range, o.aim.along)) * s;
      const y = cy + Math.max(-range, Math.min(range, o.aim.across)) * s;
      g.fillStyle = COL[o.res] || '#fff';
      g.globalAlpha = o.res === 'great' ? 0.55 : 0.95;
      g.beginPath();
      g.arc(x, y, o.res === 'miss' ? 3.2 : 2.4, 0, Math.PI * 2);
      g.fill();
      scatterPts.push({ x, y, t: o.t });
    }
    g.globalAlpha = 1;
    // mean
    const mx = cx + rep.aim.meanAlong * s;
    const my = cy + rep.aim.meanAcross * s;
    g.strokeStyle = COL.acc;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(mx - 7, my);
    g.lineTo(mx + 7, my);
    g.moveTo(mx, my - 7);
    g.lineTo(mx, my + 7);
    g.stroke();
    cv.onclick = (ev) => {
      const b = cv.getBoundingClientRect();
      const px = ev.clientX - b.left;
      const py = ev.clientY - b.top;
      let best = null;
      for (const p of scatterPts) {
        const d = Math.hypot(p.x - px, p.y - py);
        if (d < 9 && (!best || d < best.d)) best = { d, t: p.t };
      }
      if (best) showMoment(best.t);
    };
    cv.title = 'Where you click on jumps relative to the circle centre. Click a dot to see it in the replay.';
  }

  function drawBins() {
    const cv = $('cBins');
    if (!cv) return;
    const { g, w, h } = prepCanvas(cv);
    const bins = rep.aim.bins;
    const r = rep.meta.radius;
    const maxV = Math.max(r * 0.5, ...bins.map((b) => Math.abs(b.along)));
    const cx = w / 2 + 30;
    const rowH = h / bins.length;
    g.font = '12px Segoe UI';
    bins.forEach((b, i) => {
      const y = i * rowH + rowH / 2;
      g.fillStyle = '#c4c8dc';
      g.textAlign = 'left';
      g.fillText(b.label + (b.hi < 1e8 ? ' (<' + b.hi + ')' : ' (≥' + b.lo + ')'), 0, y + 4);
      g.fillStyle = '#1e2132';
      g.fillRect(cx - (w - cx - 40), y - 7, 2 * (w - cx - 40), 14);
      if (b.n) {
        const len = (b.along / maxV) * (w - cx - 40);
        g.fillStyle = b.along > 0.12 * r ? COL.miss : b.along < -0.12 * r ? COL.meh : COL.ok;
        g.fillRect(Math.min(cx, cx + len), y - 7, Math.abs(len), 14);
      }
      g.fillStyle = '#fff';
      g.textAlign = 'right';
      g.fillText(b.n ? sign(b.along) + ' px · n=' + b.n : '–', w, y + 4);
    });
    g.strokeStyle = '#555b7a';
    g.beginPath();
    g.moveTo(cx, 0);
    g.lineTo(cx, h);
    g.stroke();
    cv.title = 'Average error along the jump direction: right = too far (overflick), left = too short.';
  }

  function drawHist() {
    const cv = $('cHist');
    if (!cv) return;
    const { g, w, h } = prepCanvas(cv);
    const W = rep.timing.windows;
    const span = Math.ceil(W.meh / 10) * 10;
    const bw = Math.max(2, Math.round(span / 20));
    const nb = Math.ceil((2 * span) / bw);
    const counts = new Array(nb).fill(0);
    for (const o of rep.objects) {
      if (o.off === null || o.res === 'miss') continue;
      const k = Math.floor((o.off + span) / bw);
      if (k >= 0 && k < nb) counts[k]++;
    }
    const mx = Math.max(1, ...counts);
    const X = (v) => ((v + span) / (2 * span)) * w;
    g.fillStyle = 'rgba(255,201,74,0.07)';
    g.fillRect(X(-W.meh), 0, X(W.meh) - X(-W.meh), h - 16);
    g.fillStyle = 'rgba(123,210,90,0.08)';
    g.fillRect(X(-W.ok), 0, X(W.ok) - X(-W.ok), h - 16);
    g.fillStyle = 'rgba(94,200,255,0.10)';
    g.fillRect(X(-W.great), 0, X(W.great) - X(-W.great), h - 16);
    for (let k = 0; k < nb; k++) {
      const v = -span + (k + 0.5) * bw;
      const a = Math.abs(v);
      g.fillStyle = a <= W.great ? COL.great : a <= W.ok ? COL.ok : COL.meh;
      const bh = (counts[k] / mx) * (h - 22);
      g.fillRect(X(-span + k * bw) + 1, h - 16 - bh, w / nb - 2, bh);
    }
    g.strokeStyle = COL.acc;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(X(rep.timing.mean), 0);
    g.lineTo(X(rep.timing.mean), h - 16);
    g.stroke();
    g.strokeStyle = '#fff';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(X(0), 0);
    g.lineTo(X(0), h - 16);
    g.stroke();
    g.fillStyle = COL.mut;
    g.font = '11px Segoe UI';
    g.textAlign = 'left';
    g.fillText('early −' + span + ' ms', 0, h - 3);
    g.textAlign = 'right';
    g.fillText('late +' + span + ' ms', w, h - 3);
    cv.title = 'Verteilung deiner Klick-Abweichungen (Echtzeit-ms). Pinke Linie = dein Durchschnitt.';
  }

  // ------------------------------------------------------------- viewer
  const vc = $('viewer');
  const vg = vc.getContext('2d');
  const tc = $('timeline');
  const tg = tc.getContext('2d');
  let VW = 0;
  let VH = 0;
  let TW = 0;
  let TH = 0;
  let sc = 1;
  let ox = 0;
  let oy = 0;

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    VW = vc.clientWidth;
    VH = vc.clientHeight;
    vc.width = Math.round(VW * dpr);
    vc.height = Math.round(VH * dpr);
    vg.setTransform(dpr, 0, 0, dpr, 0, 0);
    TW = tc.clientWidth;
    TH = tc.clientHeight;
    tc.width = Math.round(TW * dpr);
    tc.height = Math.round(TH * dpr);
    tg.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pad = 70;
    baseSc = Math.min(VW / (512 + 2 * pad), VH / (384 + 2 * pad));
    baseOx = (VW - 512 * baseSc) / 2;
    baseOy = (VH - 384 * baseSc) / 2;
    applyZoom();
    if (rep) {
      drawScatter();
      drawBins();
      drawHist();
    }
  }
  // --------------------------------------------------------- viewer zoom
  // z = zoom factor, (cx, cy) = playfield point in the middle of the viewer; *To = animation targets
  let baseSc = 1;
  let baseOx = 0;
  let baseOy = 0;
  const vz = { z: 1, cx: 256, cy: 192, zTo: 1, cxTo: 256, cyTo: 192, follow: false, saved: null };
  const ZMAX = 6;
  function applyZoom() {
    sc = baseSc * vz.z;
    ox = VW / 2 - vz.cx * sc;
    oy = VH / 2 - vz.cy * sc;
  }
  // keep the zoomed view inside the playfield (with a little margin)
  function clampCentre() {
    if (vz.zTo <= 1.001) {
      vz.zTo = 1;
      vz.cxTo = 256;
      vz.cyTo = 192;
      return;
    }
    const hw = VW / 2 / (baseSc * vz.zTo);
    const hh = VH / 2 / (baseSc * vz.zTo);
    const m = 40;
    vz.cxTo = hw * 2 >= 512 + 2 * m ? 256 : Math.max(hw - m, Math.min(512 + m - hw, vz.cxTo));
    vz.cyTo = hh * 2 >= 384 + 2 * m ? 192 : Math.max(hh - m, Math.min(384 + m - hh, vz.cyTo));
  }
  // zoom by a factor while keeping the playfield point under (mx, my) in place
  function zoomAt(f, mx, my) {
    const scT = baseSc * vz.zTo;
    const px = vz.cxTo + (mx - VW / 2) / scT;
    const py = vz.cyTo + (my - VH / 2) / scT;
    vz.zTo = Math.max(1, Math.min(ZMAX, vz.zTo * f));
    const scN = baseSc * vz.zTo;
    vz.cxTo = px - (mx - VW / 2) / scN;
    vz.cyTo = py - (my - VH / 2) / scN;
    clampCentre();
    syncZoomUi();
  }
  function resetZoom() {
    vz.zTo = 1;
    vz.follow = false;
    clampCentre();
    syncZoomUi();
  }
  function cursorAt(time) {
    const F = rep.frames;
    const i = frameIdx(time);
    if (i < 0) return null;
    return [F.x[i], F.y[i]];
  }
  function stepZoom() {
    if (vz.follow && vz.zTo > 1 && rep) {
      const c = cursorAt(t);
      if (c) {
        vz.cxTo = c[0];
        vz.cyTo = c[1];
        clampCentre();
      }
    }
    const k = 0.2;
    vz.z += (vz.zTo - vz.z) * k;
    vz.cx += (vz.cxTo - vz.cx) * k;
    vz.cy += (vz.cyTo - vz.cy) * k;
    if (Math.abs(vz.z - vz.zTo) < 0.002) vz.z = vz.zTo;
    applyZoom();
  }
  function syncZoomUi() {
    const lab = $('zLab');
    if (lab) lab.textContent = vz.zTo.toFixed(vz.zTo < 10 ? 1 : 0) + '×';
    const f = $('zFollow');
    if (f) f.classList.toggle('on', vz.follow);
    const box = $('zoomBox');
    if (box) box.classList.toggle('zoomed', vz.zTo > 1.001);
    vc.classList.toggle('zoomed', vz.zTo > 1.001);
  }
  let vDrag = null;
  vc.addEventListener('wheel', (ev) => {
    if (!rep) return;
    ev.preventDefault();
    const r = vc.getBoundingClientRect();
    zoomAt(Math.exp(-ev.deltaY * 0.0016), ev.clientX - r.left, ev.clientY - r.top);
  }, { passive: false });
  vc.addEventListener('mousedown', (ev) => {
    if (!rep || vz.zTo <= 1.001) return;
    vDrag = { x: ev.clientX, y: ev.clientY };
    vz.follow = false;
    syncZoomUi();
    vc.classList.add('grabbing');
  });
  window.addEventListener('mousemove', (ev) => {
    if (!vDrag) return;
    const scT = baseSc * vz.zTo;
    vz.cxTo -= (ev.clientX - vDrag.x) / scT;
    vz.cyTo -= (ev.clientY - vDrag.y) / scT;
    // panning follows the hand directly, no easing lag
    vz.cx = vz.cxTo;
    vz.cy = vz.cyTo;
    clampCentre();
    vDrag = { x: ev.clientX, y: ev.clientY };
  });
  window.addEventListener('mouseup', () => {
    vDrag = null;
    vc.classList.remove('grabbing');
  });
  vc.addEventListener('dblclick', (ev) => {
    if (!rep) return;
    const r = vc.getBoundingClientRect();
    if (vz.zTo > 1.001) resetZoom();
    else zoomAt(2.5, ev.clientX - r.left, ev.clientY - r.top);
  });
  // zoom onto a mistake during the walkthrough; restored afterwards
  function zoomToMistake(m) {
    if (!opts.walkZoom) return;
    const x = m.ev ? m.ev.x : m.o ? m.o.x : null;
    const y = m.ev ? m.ev.y : m.o ? m.o.y : null;
    if (x === null || x === undefined) return;
    if (!vz.saved) vz.saved = { z: vz.zTo, cx: vz.cxTo, cy: vz.cyTo, follow: vz.follow };
    vz.follow = false;
    vz.zTo = Math.max(vz.saved.z, 2.2);
    vz.cxTo = x;
    vz.cyTo = y;
    clampCentre();
    syncZoomUi();
  }
  function restoreZoom() {
    if (!vz.saved) return;
    vz.zTo = vz.saved.z;
    vz.cxTo = vz.saved.cx;
    vz.cyTo = vz.saved.cy;
    vz.follow = vz.saved.follow;
    vz.saved = null;
    clampCentre();
    syncZoomUi();
  }

  const X = (x) => ox + x * sc;
  const Y = (y) => oy + y * sc;

  function frameIdx(time) {
    const F = rep.frames;
    let lo = 0;
    let hi = F.n - 1;
    if (!F.n || F.t[0] > time) return -1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (F.t[m] <= time) lo = m;
      else hi = m - 1;
    }
    return lo;
  }

  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }

  function drawViewer() {
    const g = vg;
    g.clearRect(0, 0, VW, VH);
    if (!rep) return;
    const proc = rep.proc;
    const r = proc.radius;
    const objs = proc.objects;
    const pre = proc.preempt;
    // background of the map, dimmed
    if (opts.bg && media.bgOk) {
      const iw = media.bg.naturalWidth;
      const ih = media.bg.naturalHeight;
      const k = Math.max(VW / iw, VH / ih);
      g.drawImage(media.bg, (VW - iw * k) / 2, (VH - ih * k) / 2, iw * k, ih * k);
      g.fillStyle = 'rgba(6,4,7,' + opts.dim + ')';
      g.fillRect(0, 0, VW, VH);
    }
    // playfield
    g.strokeStyle = '#1d2030';
    g.lineWidth = 1;
    g.strokeRect(X(0), Y(0), 512 * sc, 384 * sc);

    const byIdx = new Map(rep.objects.map((o) => [o.i, o]));
    // ideal line between upcoming objects
    if (opts.ideal) {
      g.setLineDash([6, 6]);
      g.lineWidth = 2;
      for (let i = 1; i < objs.length; i++) {
        const a = objs[i - 1];
        const b = objs[i];
        if (b.time < t - 150 || a.endTime > t + 900) continue;
        if (a.kind === 'spinner' || b.kind === 'spinner') continue;
        const alpha = Math.max(0, Math.min(1, 1 - (b.time - t) / 900)) * 0.7;
        g.strokeStyle = 'rgba(255,209,102,' + alpha + ')';
        g.beginPath();
        g.moveTo(X(a.endX + a.stackOffset), Y(a.endY + a.stackOffset));
        g.lineTo(X(b.x + b.stackOffset), Y(b.y + b.stackOffset));
        g.stroke();
      }
      g.setLineDash([]);
    }

    // objects (later ones first so earlier ones are on top)
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i];
      if (o.time - pre > t || o.endTime + 250 < t) continue;
      const rec = byIdx.get(i);
      const so = o.stackOffset;
      const appear = Math.min(1, (t - (o.time - pre)) / Math.max(1, proc.fadeIn));
      let fade = 1;
      const judgedAt = rec && rec.press && !rec.press.miss ? rec.press.t : o.time + rep.windows.meh;
      if (o.kind === 'circle' && t > judgedAt) fade = Math.max(0, 1 - (t - judgedAt) / 150);
      if (o.kind === 'slider' && t > o.endTime) fade = Math.max(0, 1 - (t - o.endTime) / 200);
      if (o.kind === 'spinner') {
        if (t >= o.time - 300 && t <= o.endTime) {
          g.strokeStyle = 'rgba(255,255,255,0.5)';
          g.lineWidth = 3;
          g.beginPath();
          g.arc(X(256), Y(192), 150 * sc * Math.max(0.05, 1 - (t - o.time) / Math.max(1, o.endTime - o.time)), 0, Math.PI * 2);
          g.stroke();
          g.fillStyle = '#fff';
          g.font = '600 14px Segoe UI';
          g.textAlign = 'center';
          g.fillText('Spinner', X(256), Y(192) + 5);
        }
        continue;
      }
      const a = appear * fade;
      if (a <= 0) continue;
      const col = o.colour || [255, 102, 170];
      if (o.kind === 'slider') {
        const pa = o.path;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.beginPath();
        for (let k = 0; k < pa.xs.length; k++) {
          const px = X(pa.xs[k] + so);
          const py = Y(pa.ys[k] + so);
          if (k === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.strokeStyle = 'rgba(255,255,255,' + 0.85 * a + ')';
        g.lineWidth = 2 * r * sc;
        g.stroke();
        g.strokeStyle = rgba([18, 20, 32], 0.92 * a);
        g.lineWidth = 2 * r * sc - 5;
        g.stroke();
        // failed ticks/tail of this slider
        if (rec && rec.nested) {
          for (const n of rec.nested) {
            if (n.t > t) continue;
            g.fillStyle = COL.brk;
            g.beginPath();
            g.arc(X(n.x), Y(n.y), Math.max(4, r * sc * 0.28), 0, Math.PI * 2);
            g.fill();
          }
        }
        if (t >= o.time && t <= o.endTime) {
          P.sliderPosAt(o, t, tmp);
          g.strokeStyle = 'rgba(255,255,255,0.35)';
          g.lineWidth = 2;
          g.beginPath();
          g.arc(X(tmp[0] + so), Y(tmp[1] + so), r * 2.4 * sc, 0, Math.PI * 2);
          g.stroke();
          g.fillStyle = 'rgba(255,255,255,0.85)';
          g.beginPath();
          g.arc(X(tmp[0] + so), Y(tmp[1] + so), r * 0.8 * sc, 0, Math.PI * 2);
          g.fill();
        }
      }
      if (t <= judgedAt + 150 || o.kind === 'circle') {
        const ha = o.kind === 'slider' && t > judgedAt ? Math.max(0, 1 - (t - judgedAt) / 150) * appear : a;
        if (ha > 0) {
          const x = X(o.x + so);
          const y = Y(o.y + so);
          g.fillStyle = rgba(col, 0.75 * ha);
          g.strokeStyle = 'rgba(255,255,255,' + ha + ')';
          g.lineWidth = Math.max(2, r * sc * 0.12);
          g.beginPath();
          g.arc(x, y, r * sc * 0.94, 0, Math.PI * 2);
          g.fill();
          g.stroke();
          g.fillStyle = 'rgba(255,255,255,' + ha + ')';
          g.font = '600 ' + Math.round(r * sc * 0.75) + 'px Segoe UI';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(String(o.number || ''), x, y + 1);
          g.textBaseline = 'alphabetic';
          if (t < o.time) {
            const k = 1 + 3 * ((o.time - t) / pre);
            g.strokeStyle = rgba(col, ha);
            g.lineWidth = 2;
            g.beginPath();
            g.arc(x, y, r * sc * k, 0, Math.PI * 2);
            g.stroke();
          }
        }
      }
    }

    // judgements, clicks and error vectors of the last moments
    for (const o of rep.objects) {
      const jt = o.press && !o.press.miss ? o.press.t : o.t + rep.windows.meh;
      if (jt > t || jt < t - 900) continue;
      const age = (t - jt) / 900;
      const x = X(o.x);
      const y = Y(o.y);
      g.globalAlpha = 1 - age;
      if (o.press) {
        const px = X(o.press.x);
        const py = Y(o.press.y);
        if (o.res !== 'great') {
          g.strokeStyle = o.res === 'miss' ? COL.miss : COL[o.res];
          g.lineWidth = 2;
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(px, py);
          g.stroke();
        }
        g.strokeStyle = '#fff';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(px - 6, py - 6);
        g.lineTo(px + 6, py + 6);
        g.moveTo(px + 6, py - 6);
        g.lineTo(px - 6, py + 6);
        g.stroke();
      }
      if (o.res !== 'great') {
        g.fillStyle = COL[o.res];
        g.font = '700 ' + Math.round(Math.max(13, r * sc * 0.6)) + 'px Segoe UI';
        g.textAlign = 'center';
        g.fillText(o.res === 'miss' ? '✕' : RESLABEL[o.res], x, y - r * sc - 6 - age * 10);
      }
      g.globalAlpha = 1;
    }

    // focus highlight
    if (focus && Math.abs(t - focus.t) < 1600) {
      const o = rep.objects.find((q) => Math.abs(q.t - focus.t) < 1) || null;
      if (o) {
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 140);
        g.strokeStyle = 'rgba(255,102,170,' + (0.5 + 0.5 * pulse) + ')';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(X(o.x), Y(o.y), rep.proc.radius * sc * (1.45 + 0.15 * pulse), 0, Math.PI * 2);
        g.stroke();
      }
    }

    // cursor trail + cursor
    const F = rep.frames;
    const i = frameIdx(t);
    if (i >= 0) {
      if (opts.trail || (walk && walk.phase !== 'lead')) {
        const t0 = t - (walk && walk.phase !== 'lead' ? 600 : 260) * rep.meta.rate;
        let j = i;
        while (j > 0 && F.t[j - 1] >= t0) j--;
        for (let k = j + 1; k <= i; k++) {
          const a = (F.t[k] - t0) / (t - t0);
          g.strokeStyle = 'rgba(120,220,255,' + Math.max(0, a) * 0.8 + ')';
          g.lineWidth = 3;
          g.beginPath();
          g.moveTo(X(F.x[k - 1]), Y(F.y[k - 1]));
          g.lineTo(X(F.x[k]), Y(F.y[k]));
          g.stroke();
        }
      }
      let cx = F.x[i];
      let cy = F.y[i];
      if (i + 1 < F.n && F.t[i + 1] > F.t[i]) {
        const f = (t - F.t[i]) / (F.t[i + 1] - F.t[i]);
        cx += (F.x[i + 1] - cx) * f;
        cy += (F.y[i + 1] - cy) * f;
      }
      const keys = F.k[i] & 3;
      g.fillStyle = keys ? COL.acc : '#ffffff';
      g.strokeStyle = '#000';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(X(cx), Y(cy), Math.max(5, r * sc * 0.22), 0, Math.PI * 2);
      g.fill();
      g.stroke();
      // key indicators
      const kx = baseOx + 512 * baseSc + 14;
      const ky = baseOy;
      ['L', 'R'].forEach((lab, n) => {
        const on = keys & (n + 1);
        g.fillStyle = on ? COL.acc : '#1b1e2e';
        g.fillRect(kx, ky + n * 34, 28, 28);
        g.fillStyle = on ? '#fff' : COL.mut;
        g.font = '600 13px Segoe UI';
        g.textAlign = 'center';
        g.fillText(lab, kx + 14, ky + n * 34 + 19);
      });
    }

    drawBreakAndCountdown(g);
    if (walk) drawMistake(g, walk.m);
    if (opts.hud) drawHud(g);

    // info box: last judged object
    let last = null;
    for (const o of rep.objects) {
      const jt = o.press && !o.press.miss ? o.press.t : o.t + rep.windows.meh;
      if (jt <= t && jt > t - 1200) last = o;
    }
    if (last && !walk) {
      const lines = [];
      lines.push((last.kind === 'slider' ? 'Slider' : 'Circle') + ' ' + (last.i + 1) + ' · ' + (last.res === 'miss' ? 'Miss – ' + (CAUSE[last.cause] || '') : RESLABEL[last.res]));
      if (last.off !== null && last.res !== 'miss') lines.push('Timing ' + sign(last.off, 1) + ' ms (' + (last.off < 0 ? 'early' : 'late') + ')');
      if (last.aim && last.cat === 'jump') {
        const al = last.aim.along;
        lines.push('Jump ' + Math.round(last.D) + ' px · ' + (Math.abs(al) < 0.2 * r ? 'centred' : al > 0 ? Math.round(al) + ' px too far' : Math.round(-al) + ' px too short') + (last.aim.corrected ? ' · overshoot + back' : ''));
      }
      g.font = '13px Segoe UI';
      const bw = Math.max(...lines.map((s) => g.measureText(s).width)) + 20;
      g.fillStyle = 'rgba(14,15,24,0.88)';
      g.fillRect(10, VH - 14 - lines.length * 18, bw, lines.length * 18 + 6);
      g.fillStyle = last.res === 'miss' ? COL.miss : '#e8e8f0';
      g.textAlign = 'left';
      lines.forEach((s, n) => {
        g.fillText(s, 20, VH - 14 - lines.length * 18 + 16 + n * 18);
        g.fillStyle = '#c4c8dc';
      });
    }
  }

  // -------------------------------------------------------------- media
  // music + background of the map: served by the main process from the osu! files it saw via tosu
  const media = { aud: new Audio(), audOk: false, bg: new Image(), bgOk: false, md5: '', hint: '' };
  media.aud.preload = 'auto';
  media.aud.oncanplay = () => (media.audOk = true);
  media.aud.onerror = () => {
    media.audOk = false;
    if (!media.md5) return;
    // the music files are only known through the live view
    media.hint = document.getElementById('ptraceHelp')
      ? 'music: allow the live view first (Live tab), then select this map once in osu!'
      : 'music: select this map once in osu! (song select) – the reviewer picks it up';
    syncOptsUi();
  };
  media.bg.onload = () => (media.bgOk = true);
  media.bg.onerror = () => {
    const tried = media.bgTry || [];
    if (tried.length) {
      media.bg.src = tried.shift();
      media.bgTry = tried;
    } else media.bgOk = false;
  };
  function loadMedia(e) {
    const md5 = (e && e.md5) || (rep.replayHeader && rep.replayHeader.beatmapMd5) || '';
    media.md5 = md5;
    media.hint = '';
    media.audOk = false;
    media.bgOk = false;
    media.aud.pause();
    media.aud.preservesPitch = !rep.meta.mods.some((m) => m === 'NC' || m === 'DC');
    if (md5) media.aud.src = 'reviewer://media/' + md5 + '/audio';
    else media.aud.removeAttribute('src');
    const urls = [];
    if (md5) urls.push('reviewer://media/' + md5 + '/bg', 'reviewer://bg/' + md5);
    if (e && e.setId > 0) urls.push('reviewer://cover/' + e.setId + '/cover@2x');
    media.bgTry = urls.slice(1);
    if (urls.length) media.bg.src = urls[0];
    syncOptsUi();
  }
  let actx = null;
  let clickBuf = null;
  let hitBuf = null;
  function ensureAudio() {
    if (actx) {
      if (actx.state === 'suspended') actx.resume();
      return;
    }
    try {
      actx = new AudioContext();
    } catch (e) {
      return;
    }
    const sr = actx.sampleRate;
    // your key presses: short filtered noise tick
    clickBuf = actx.createBuffer(1, Math.round(sr * 0.03), sr);
    const c = clickBuf.getChannelData(0);
    for (let i = 0; i < c.length; i++) c[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.004));
    // perfect hitsound: soft wooden "tock"
    hitBuf = actx.createBuffer(1, Math.round(sr * 0.06), sr);
    const h = hitBuf.getChannelData(0);
    for (let i = 0; i < h.length; i++) h[i] = Math.sin((2 * Math.PI * 1150 * i) / sr) * Math.exp(-i / (sr * 0.012)) * 0.8;
  }
  function blip(buf, vol) {
    if (!actx || !buf) return;
    const src = actx.createBufferSource();
    src.buffer = buf;
    const gn = actx.createGain();
    gn.gain.value = vol;
    src.connect(gn).connect(actx.destination);
    src.start();
  }
  // audio follows the replay clock; when it plays, it is the clock
  function syncAudio() {
    const a = media.aud;
    const rateNow = speed * rep.meta.rate;
    const want = playing && opts.music && media.audOk && t >= 0 && (!a.duration || t < a.duration * 1000 - 50) && rateNow >= 0.0625 && rateNow <= 4;
    if (!want) {
      if (!a.paused) a.pause();
      return;
    }
    a.volume = Math.max(0, Math.min(1, opts.vol));
    if (Math.abs(a.playbackRate - rateNow) > 1e-3) a.playbackRate = rateNow;
    if (a.paused) {
      a.currentTime = t / 1000;
      const pr = a.play();
      if (pr && pr.catch) pr.catch(() => {});
      return;
    }
    const at = a.currentTime * 1000;
    if (Math.abs(at - t) > 90) a.currentTime = t / 1000;
    else t += (at - t) * 0.5;
  }
  // your clicks / perfect hitsounds while playing forward
  function playSounds() {
    if (!playing || !(opts.clicks || opts.hits) || t <= prevT || t - prevT > 300 * rep.meta.rate) return;
    ensureAudio();
    if (opts.clicks) for (const p of rep.presses) if (p.t > prevT && p.t <= t) blip(clickBuf, opts.clickVol);
    if (opts.hits) for (const o of rep.proc.objects) if (o.time > prevT && o.time <= t && o.kind !== 'spinner') blip(hitBuf, opts.clickVol * 0.9);
  }

  // --------------------------------------------------- mistake walkthrough
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  function stepWalk(ts) {
    const w = walk;
    if (w.phase === 'lead') {
      if (!playing) {
        w.phase = 'pause';
        return;
      }
      if (t >= w.end) {
        playing = false;
        if (opts.rewind && t > w.m.t + 5) {
          w.phase = 'rewind';
          w.from = t;
          w.ts0 = ts;
        } else {
          t = w.m.t;
          w.phase = 'freeze';
          w.frozenAt = ts;
          zoomToMistake(w.m);
        }
      }
    } else if (w.phase === 'rewind') {
      const p = Math.min(1, (ts - w.ts0) / 520);
      t = w.from + (w.m.t - w.from) * ease(p);
      if (p >= 1) {
        w.phase = 'freeze';
        w.frozenAt = ts;
        zoomToMistake(w.m);
      }
    } else if (w.phase === 'freeze') {
      t = w.m.t;
      if (opts.auto && ts - w.frozenAt > 2800) {
        const k = errors.indexOf(w.m);
        if (k >= 0 && errors[k + 1]) startWalk(errors[k + 1]);
      }
    }
  }
  function mistakeText(m) {
    const o = m.o;
    const r = rep.proc.radius;
    const rate = rep.meta.rate;
    if (m.kind === 'break' || m.kind === 'tail') {
      const why = SLIDER_WHY[m.ev.why] || 'Lost the slider';
      return { tag: m.kind === 'tail' ? 'Slider end missed' : 'Slider break', col: COL.brk, main: why,
        sub: m.ev.why === 'slipped' && m.ev.dist ? 'Cursor was ' + (m.ev.dist / 2.4).toFixed(1) + '× outside the follow circle' : m.kind === 'tail' ? 'Costs accuracy, not combo' : 'Breaks your combo' };
    }
    if (m.kind === 'moment' || !o) return { tag: 'Example', col: COL.acc, main: 'This moment', sub: '' };
    const off = o.off;
    const timing = off !== null && off !== undefined ? Math.abs(Math.round(off)) + ' ms ' + (off < 0 ? 'early' : 'late') : '';
    if (o.res === 'miss') {
      const cause = CAUSE[o.cause] || 'Miss';
      let sub = '';
      if (o.cause === 'aim' && o.press) sub = 'Clicked ' + Math.round(Math.hypot(o.press.x - o.x, o.press.y - o.y) - r) + ' px outside the circle';
      else if (o.cause === 'early' && o.press) sub = 'Clicked ' + Math.round((o.t - o.press.t) / rate) + ' ms before the note – outside the hit window';
      else if (o.cause === 'late') sub = 'The click came after the hit window closed';
      else if (o.cause === 'notelock') sub = 'The previous note was still active, so this click was ignored';
      else if (o.cause === 'noclick-there') sub = 'Your cursor was on the note – you just did not press';
      else if (o.cause === 'noclick') sub = 'No key press and the cursor was elsewhere';
      else if (o.cause === 'skipped') sub = 'You clicked the next note instead';
      return { tag: 'Miss', col: COL.miss, main: cause, sub };
    }
    let main = timing ? 'Hit ' + timing : RESLABEL[o.res];
    let sub = '';
    if (o.aim && o.cat === 'jump') {
      const al = o.aim.along;
      sub = Math.abs(al) < 0.2 * r ? 'Aim was fine – it was the timing' : al > 0 ? 'Landed ' + Math.round(al) + ' px past the centre (overflick)' : 'Landed ' + Math.round(-al) + ' px short of the centre';
    }
    return { tag: RESLABEL[o.res], col: COL[o.res], main, sub };
  }
  function drawMistake(g, m) {
    const o = m.o;
    const r = rep.proc.radius;
    const freeze = walk.phase === 'freeze' || walk.phase === 'pause';
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 160);
    const info = mistakeText(m);
    // where it happened
    const px = m.ev ? m.ev.x : o ? o.x : null;
    const py = m.ev ? m.ev.y : o ? o.y : null;
    if (px !== null && px !== undefined) {
      g.strokeStyle = info.col;
      g.globalAlpha = freeze ? 0.6 + 0.4 * pulse : 0.45;
      g.lineWidth = 3;
      g.beginPath();
      g.arc(X(px), Y(py), r * sc * (m.ev ? 2.4 : 1.35 + 0.12 * pulse), 0, Math.PI * 2);
      g.stroke();
      g.globalAlpha = 1;
    }
    if (freeze) {
      // cursor path around the moment: before (solid) and after (dashed)
      const F = rep.frames;
      const i0 = Math.max(0, frameIdx(m.t - 500 * rep.meta.rate));
      const i1 = Math.max(0, frameIdx(m.t + 250 * rep.meta.rate));
      const im = Math.max(0, frameIdx(m.t));
      g.lineWidth = 2;
      g.setLineDash([4, 5]);
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.beginPath();
      for (let k = im; k <= i1; k++) (k === im ? g.moveTo : g.lineTo).call(g, X(F.x[k]), Y(F.y[k]));
      g.stroke();
      g.setLineDash([]);
      for (let k = i0 + 1; k <= im; k++) {
        g.strokeStyle = 'rgba(120,220,255,' + (0.25 + (0.75 * (k - i0)) / Math.max(1, im - i0)) + ')';
        g.beginPath();
        g.moveTo(X(F.x[k - 1]), Y(F.y[k - 1]));
        g.lineTo(X(F.x[k]), Y(F.y[k]));
        g.stroke();
      }
      // click vs. target
      if (o && o.press && !m.ev) {
        const cx = X(o.press.x);
        const cy = Y(o.press.y);
        g.strokeStyle = info.col;
        g.lineWidth = 2;
        g.setLineDash([5, 4]);
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(X(o.x), Y(o.y));
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = info.col;
        g.beginPath();
        g.arc(cx, cy, 5, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(X(o.x), Y(o.y), 3, 0, Math.PI * 2);
        g.fill();
      }
      // timing bar under the note: hit windows + where the click landed
      if (o && o.off !== null && o.off !== undefined && !m.ev) {
        const W = rep.timing.windows;
        const bw = Math.max(120, r * sc * 4);
        const bx = X(o.x) - bw / 2;
        const by = Math.min(VH - 30, Y(o.y) + r * sc * 1.6 + 8);
        const xOf = (v) => bx + bw / 2 + (Math.max(-W.meh, Math.min(W.meh, v)) / W.meh) * (bw / 2);
        g.fillStyle = 'rgba(14,10,13,0.85)';
        g.fillRect(bx - 6, by - 6, bw + 12, 22);
        g.fillStyle = rgba([255, 204, 34], 0.55);
        g.fillRect(xOf(-W.meh), by, xOf(W.meh) - xOf(-W.meh), 8);
        g.fillStyle = rgba([179, 217, 68], 0.7);
        g.fillRect(xOf(-W.ok), by, xOf(W.ok) - xOf(-W.ok), 8);
        g.fillStyle = rgba([102, 204, 255], 0.85);
        g.fillRect(xOf(-W.great), by, xOf(W.great) - xOf(-W.great), 8);
        g.fillStyle = '#fff';
        g.fillRect(xOf(0) - 0.5, by - 3, 1, 14);
        g.fillStyle = info.col;
        const mx = xOf(o.off);
        g.beginPath();
        g.moveTo(mx, by - 4);
        g.lineTo(mx - 5, by - 10);
        g.lineTo(mx + 5, by - 10);
        g.fill();
        g.fillRect(mx - 1, by - 4, 2, 16);
      }
    }
    // banner
    const k = errors.indexOf(m);
    const label = info.tag.toUpperCase();
    g.font = '800 12px Segoe UI';
    const lw = g.measureText(label).width + 16;
    g.font = '700 15px Segoe UI';
    const mw = g.measureText(info.main).width;
    g.font = '12.5px Segoe UI';
    const sw = info.sub ? g.measureText(info.sub).width : 0;
    const w = Math.max(lw + 10 + mw, sw) + 28;
    const h = info.sub ? 54 : 36;
    const bx = (VW - w) / 2;
    const by = 12;
    g.globalAlpha = freeze ? 1 : 0.8;
    g.fillStyle = 'rgba(16,11,15,0.92)';
    roundRect(g, bx, by, w, h, 10);
    g.fill();
    g.strokeStyle = info.col;
    g.lineWidth = 1.5;
    g.stroke();
    g.fillStyle = info.col;
    roundRect(g, bx + 12, by + 9, lw, 19, 6);
    g.fill();
    g.fillStyle = '#120c10';
    g.font = '800 12px Segoe UI';
    g.textAlign = 'left';
    g.fillText(label, bx + 20, by + 23);
    g.fillStyle = '#fff';
    g.font = '700 15px Segoe UI';
    g.fillText(info.main, bx + 12 + lw + 10, by + 24);
    if (info.sub) {
      g.fillStyle = '#cbbfc6';
      g.font = '12.5px Segoe UI';
      g.fillText(info.sub, bx + 14, by + 45);
    }
    g.globalAlpha = 1;
    // what is happening
    g.font = '600 11.5px Segoe UI';
    g.textAlign = 'center';
    g.fillStyle = 'rgba(255,255,255,0.6)';
    const phase = walk.phase === 'lead' ? 'Watch the lead-up …' : walk.phase === 'rewind' ? 'Rewinding to the mistake …' : (k >= 0 ? 'Mistake ' + (k + 1) + ' of ' + errors.length + ' · ' : '') + 'N next · R replay · Space continue';
    g.fillText(phase, VW / 2, by + h + 17);
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  // ------------------------------------------- breaks, countdown, live stats
  function drawBreakAndCountdown(g) {
    const rate = rep.meta.rate;
    for (const br of rep.proc.breaks || []) {
      if (t < br.start || t > br.end) continue;
      const total = br.end - br.start;
      const left = br.end - t;
      const cx = VW / 2;
      const cy = Y(192);
      const bw = Math.min(360, 512 * sc * 0.7) * (left / total);
      g.fillStyle = 'rgba(10,7,10,0.55)';
      g.fillRect(0, cy - 46, VW, 92);
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.font = '800 13px Segoe UI';
      g.textAlign = 'center';
      g.fillText('BREAK', cx, cy - 20);
      g.font = '800 34px Segoe UI';
      g.fillText(String(Math.ceil(left / rate / 1000)), cx, cy + 16);
      g.fillStyle = COL.acc;
      g.fillRect(cx - bw / 2, cy + 28, bw, 4);
      if (left < 1200 * rate && Math.floor(performance.now() / 180) % 2 === 0) {
        g.fillStyle = 'rgba(255,255,255,0.8)';
        g.font = '800 24px Segoe UI';
        g.fillText('▶', cx - 120, cy + 10);
        g.fillText('◀', cx + 120, cy + 10);
      }
    }
    if (countdown) {
      const { b, first } = countdown;
      const k = Math.floor((t - (first - 4 * b)) / b); // 0..3 → 3,2,1,Go
      if (k >= 0 && k <= 3) {
        const f = (t - (first - 4 * b)) / b - k;
        g.globalAlpha = 1 - f * 0.8;
        g.fillStyle = k === 3 ? COL.acc : '#fff';
        g.font = '900 ' + Math.round(54 + 30 * (1 - f)) + 'px Segoe UI';
        g.textAlign = 'center';
        g.fillText(k === 3 ? 'GO!' : String(3 - k), VW / 2, Y(192) + 20);
        g.globalAlpha = 1;
      }
    }
  }
  function drawHud(g) {
    const s = A.liveStats(rep, t);
    const x = 12;
    let y = 12;
    const w = 168;
    g.fillStyle = 'rgba(14,10,13,0.78)';
    roundRect(g, x, y, w, 98, 10);
    g.fill();
    g.textAlign = 'left';
    g.fillStyle = '#fff';
    g.font = '800 22px Segoe UI';
    g.fillText((s.acc * 100).toFixed(2) + '%', x + 11, y + 29);
    g.textAlign = 'right';
    g.font = '800 18px Segoe UI';
    g.fillStyle = s.combo ? '#fff' : COL.mut;
    g.fillText(s.combo + 'x', x + w - 11, y + 28);
    g.font = '600 11px Segoe UI';
    g.fillStyle = COL.mut;
    g.fillText('max ' + s.maxCombo + 'x', x + w - 11, y + 44);
    g.textAlign = 'left';
    g.fillText('live accuracy', x + 11, y + 44);
    y += 54;
    const cells = [['300', s.great, COL.great], ['100', s.ok, COL.ok], ['50', s.meh, COL.meh], ['✕', s.miss, COL.miss]];
    cells.forEach(([lab, n, c], i) => {
      const cx = x + 11 + i * 39;
      g.fillStyle = c;
      g.font = '700 10px Segoe UI';
      g.fillText(lab, cx, y + 10);
      g.fillStyle = '#fff';
      g.font = '700 14px Segoe UI';
      g.fillText(String(n), cx, y + 26);
    });
    g.fillStyle = COL.mut;
    g.font = '10.5px Segoe UI';
    g.fillText('ticks ' + s.tickHit + '/' + (s.tickHit + s.tickMiss) + ' · ends ' + s.tailHit + '/' + (s.tailHit + s.tailMiss), x + 11, y + 40);
  }

  // ------------------------------------------------------ options popover
  function syncOptsUi() {
    const box = $('rvOpts');
    if (!box) return;
    for (const el of box.querySelectorAll('[data-o]')) {
      const k = el.dataset.o;
      if (el.type === 'checkbox') el.checked = !!opts[k];
      else el.value = String(opts[k]);
    }
    for (const el of box.querySelectorAll('[data-dep]')) el.classList.toggle('off', !opts[el.dataset.dep]);
    const hint = $('rvMediaHint');
    if (hint) {
      hint.textContent = media.hint || '';
      hint.style.display = media.hint ? '' : 'none';
    }
    const sb = $('bSound');
    if (sb) {
      sb.innerHTML = UI.icon(opts.music && !media.hint ? 'volume-2' : 'volume-x');
      sb.title = media.hint ? media.hint : opts.music ? 'Music on (M)' : 'Music off (M)';
      sb.classList.toggle('on', opts.music && !media.hint);
    }
  }
  function wireOpts() {
    const box = $('rvOpts');
    if (!box) return;
    for (const el of box.querySelectorAll('[data-o]')) {
      const ev = el.type === 'range' ? 'input' : 'change';
      el.addEventListener(ev, () => {
        const k = el.dataset.o;
        opts[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? parseFloat(el.value) : isFinite(+el.value) && el.value !== '' ? +el.value : el.value;
        if (k === 'level' && rep) filterMistakes();
        if ((k === 'clicks' || k === 'hits') && opts[k]) ensureAudio();
        saveOpts();
        syncOptsUi();
      });
    }
    $('bOpts').onclick = (ev) => {
      ev.stopPropagation();
      box.classList.toggle('hidden');
    };
    $('bSound').onclick = () => {
      opts.music = !opts.music;
      saveOpts();
      syncOptsUi();
    };
    document.addEventListener('click', (ev) => {
      if (!box.classList.contains('hidden') && !box.contains(ev.target) && ev.target !== $('bOpts')) box.classList.add('hidden');
    });
    syncOptsUi();
  }

  // ----------------------------------------------------------- timeline
  function tlFull() {
    const p = rep.proc;
    return { a: p.firstTime - 1000, b: p.lastTime + 1000 };
  }
  // zoom: tv = shown range, tvTo = target (smoothly animated); null = whole map
  let tv = null;
  let tvTo = null;
  function tlRange() {
    return tv || tlFull();
  }
  function animateTimeline() {
    const full = tlFull();
    if (!tv && !tvTo) return;
    const to = tvTo || full;
    const cur = tv || full;
    // follow the playhead while playing
    if (tvTo && playing) {
      const span = tvTo.b - tvTo.a;
      if (t > tvTo.b - span * 0.12 || t < tvTo.a) {
        const a = Math.max(full.a, Math.min(full.b - span, t - span * 0.3));
        tvTo = { a, b: a + span };
      }
    }
    const k = 0.22;
    const na = cur.a + (to.a - cur.a) * k;
    const nb = cur.b + (to.b - cur.b) * k;
    if (Math.abs(na - to.a) < 2 && Math.abs(nb - to.b) < 2) tv = tvTo ? { a: to.a, b: to.b } : null;
    else tv = { a: na, b: nb };
  }
  function zoomTimeline(factor, frac) {
    const full = tlFull();
    const cur = tvTo || tv || full;
    const span = cur.b - cur.a;
    const ns = Math.max(1200, Math.min(full.b - full.a, span * factor));
    if (ns >= full.b - full.a - 1) {
      tvTo = null;
      return;
    }
    const pivot = cur.a + frac * span;
    const a = Math.max(full.a, Math.min(full.b - ns, pivot - frac * ns));
    tvTo = { a, b: a + ns };
    if (!tv) tv = { a: full.a, b: full.b };
  }
  function panTimeline(dms) {
    const full = tlFull();
    const cur = tvTo || tv;
    if (!cur) return;
    const span = cur.b - cur.a;
    const a = Math.max(full.a, Math.min(full.b - span, cur.a + dms));
    tvTo = { a, b: a + span };
  }
  function drawTimeline() {
    const g = tg;
    g.clearRect(0, 0, TW, TH);
    if (!rep) return;
    const { a, b } = tlRange();
    const Xt = (v) => ((v - a) / (b - a)) * TW;
    const W = rep.timing.windows;
    const span = b - a;
    const zoomed = !!tv;
    const mid = TH / 2 + 4;
    const yOf = (off) => mid + (Math.max(-W.meh, Math.min(W.meh, off)) / W.meh) * (TH / 2 - 16);
    // sections
    for (const s of rep.sections) {
      g.fillStyle = 'rgba(255,102,170,0.10)';
      g.fillRect(Xt(s.start), 0, Xt(s.end) - Xt(s.start), TH);
    }
    for (const br of rep.proc.breaks || []) {
      const x0 = Xt(br.start);
      const w = Xt(br.end) - x0;
      g.fillStyle = 'rgba(120,200,255,0.07)';
      g.fillRect(x0, 0, w, TH);
      if (w > 34) {
        g.fillStyle = 'rgba(160,215,255,0.55)';
        g.font = '600 10px Segoe UI';
        g.textAlign = 'center';
        g.fillText('Break', x0 + w / 2, TH - 4);
      }
    }
    // zoomed in: second grid + note bars with their judgement colour
    if (zoomed) {
      const step = span > 30000 ? 5000 : span > 8000 ? 1000 : span > 3000 ? 500 : 250;
      g.font = '9px Segoe UI';
      g.textAlign = 'left';
      for (let v = Math.ceil(a / step) * step; v < b; v += step) {
        const x = Xt(v);
        g.fillStyle = 'rgba(255,255,255,0.05)';
        g.fillRect(x, 0, 1, TH);
        if (v % (step * 2) === 0) {
          g.fillStyle = 'rgba(255,255,255,0.3)';
          g.fillText(fmtS(v / rep.meta.rate), x + 3, TH - 4);
        }
      }
      if (span < 25000) {
        for (const o of rep.proc.objects) {
          if (o.endTime < a || o.time > b) continue;
          const x0 = Xt(o.time);
          const x1 = Math.max(x0 + 3, Xt(o.endTime));
          g.fillStyle = o.kind === 'spinner' ? 'rgba(255,255,255,0.25)' : o.kind === 'slider' ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.3)';
          g.fillRect(x0, 13, x1 - x0, 5);
        }
      }
    }
    g.strokeStyle = '#2c3046';
    g.beginPath();
    g.moveTo(0, mid);
    g.lineTo(TW, mid);
    g.stroke();
    for (const o of rep.objects) {
      const x = Xt(o.t);
      if (o.res === 'miss') {
        g.fillStyle = COL.miss;
        g.fillRect(x - 1, 0, 2, 10);
      } else if (o.off !== null) {
        g.fillStyle = COL[o.res];
        g.globalAlpha = o.res === 'great' ? 0.5 : 0.95;
        g.fillRect(x - 1, yOf(o.off) - 1, 2.4, 2.4);
        g.globalAlpha = 1;
      }
    }
    for (const e of rep.sliderEvents) {
      if (e.kind === 'tail') continue;
      g.fillStyle = COL.brk;
      g.fillRect(Xt(e.t) - 1, TH - 10, 2, 10);
    }
    g.fillStyle = COL.mut;
    g.font = '10px Segoe UI';
    g.textAlign = 'left';
    g.fillText('early', 4, 22);
    g.fillText('late', 4, TH - 14);
    g.fillStyle = COL.miss;
    g.fillText('Miss', TW - 30, 10);
    // mistakes that N/P step through: small markers on top, the current one highlighted
    for (const m of errors) {
      const x = Xt(m.at);
      if (x < -4 || x > TW + 4) continue;
      const cur = walk && walk.m === m;
      g.fillStyle = cur ? '#fff' : m.kind === 'miss' ? COL.miss : m.kind === 'break' ? COL.brk : m.kind === 'meh' ? COL.meh : m.kind === 'ok' ? COL.ok : COL.brk;
      g.beginPath();
      g.moveTo(x - (cur ? 5 : 3.5), 0);
      g.lineTo(x + (cur ? 5 : 3.5), 0);
      g.lineTo(x, cur ? 8 : 6);
      g.fill();
    }
    // overview strip when zoomed
    if (zoomed) {
      const full = tlFull();
      const fx = (v) => ((v - full.a) / (full.b - full.a)) * TW;
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.fillRect(0, TH - 3, TW, 3);
      g.fillStyle = 'rgba(255,102,171,0.8)';
      g.fillRect(fx(a), TH - 3, Math.max(3, fx(b) - fx(a)), 3);
      g.fillStyle = 'rgba(255,255,255,0.45)';
      g.font = '600 10px Segoe UI';
      g.textAlign = 'right';
      g.fillText(((full.b - full.a) / span).toFixed(1) + '× · double-click to reset', TW - 6, 22);
    }
    // playhead
    g.fillStyle = '#fff';
    g.fillRect(Xt(t) - 1, 0, 2, TH);
  }
  function seekFromTimeline(ev) {
    if (!rep) return;
    const b = tc.getBoundingClientRect();
    const { a, b: e } = tlRange();
    t = a + ((ev.clientX - b.left) / b.width) * (e - a);
    stopAt = null;
    focus = null;
    endWalk();
  }
  let dragging = false;
  let panning = null;
  tc.addEventListener('mousedown', (ev) => {
    if (ev.button === 1 || (ev.button === 0 && ev.altKey)) {
      panning = { x: ev.clientX };
      ev.preventDefault();
      return;
    }
    if (ev.button !== 0) return;
    dragging = true;
    seekFromTimeline(ev);
  });
  window.addEventListener('mousemove', (ev) => {
    if (dragging) seekFromTimeline(ev);
    else if (panning && rep) {
      const { a, b } = tlRange();
      panTimeline(((panning.x - ev.clientX) / tc.clientWidth) * (b - a));
      panning.x = ev.clientX;
    }
  });
  window.addEventListener('mouseup', () => {
    dragging = false;
    panning = null;
  });
  tc.addEventListener('wheel', (ev) => {
    if (!rep) return;
    ev.preventDefault();
    const r = tc.getBoundingClientRect();
    if (ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
      const { a, b } = tlRange();
      panTimeline(((ev.shiftKey ? ev.deltaY : ev.deltaX) / r.width) * (b - a));
    } else zoomTimeline(Math.exp(ev.deltaY * 0.0018), (ev.clientX - r.left) / r.width);
  }, { passive: false });
  tc.addEventListener('dblclick', () => (tvTo = null));

  // ----------------------------------------------------------- controls
  function setSpeed(s) {
    speed = s;
    for (const b of document.querySelectorAll('.sp')) b.classList.toggle('on', parseFloat(b.dataset.s) === s);
  }
  function jumpError(dir) {
    if (!rep || !errors.length) return;
    let target = null;
    const cur = walk ? walk.m.t : t;
    if (walk && errors.includes(walk.m)) {
      const k = errors.indexOf(walk.m) + dir;
      target = errors[k] || null;
    } else if (dir > 0) target = errors.find((m) => m.t > cur + 5);
    else for (const m of errors) if (m.t < cur - 5) target = m;
    if (!target) {
      UI.toast(dir > 0 ? 'No more mistakes after this one' : 'This is the first mistake');
      return;
    }
    startWalk(target);
  }
  function togglePlay() {
    if (walk && walk.phase !== 'lead') endWalk();
    playing = !playing;
    stopAt = null;
    ensureAudio();
  }
  $('bPlay').onclick = togglePlay;
  $('bBack').onclick = () => {
    endWalk();
    t -= 2000 * rep.meta.rate;
  };
  $('bFwd').onclick = () => {
    endWalk();
    t += 2000 * rep.meta.rate;
  };
  $('bPrev').onclick = () => jumpError(-1);
  $('bNext').onclick = () => jumpError(1);
  for (const b of document.querySelectorAll('.sp')) b.onclick = () => setSpeed(parseFloat(b.dataset.s));
  window.addEventListener('keydown', (ev) => {
    if (!rep || !RV.active() || ev.target.tagName === 'SELECT' || ev.target.tagName === 'INPUT') return;
    if (ev.code === 'Space') {
      togglePlay();
      ev.preventDefault();
    } else if (ev.code === 'ArrowLeft') {
      endWalk();
      t -= (ev.shiftKey ? 5000 : 1000) * rep.meta.rate;
    } else if (ev.code === 'ArrowRight') {
      endWalk();
      t += (ev.shiftKey ? 5000 : 1000) * rep.meta.rate;
    } else if (ev.code === 'KeyM') {
      opts.music = !opts.music;
      saveOpts();
      syncOptsUi();
    } else if (ev.code === 'KeyR' && walk) startWalk(walk.m);
    else if (ev.code === 'Equal' || ev.code === 'NumpadAdd') zoomAt(1.4, VW / 2, VH / 2);
    else if (ev.code === 'Minus' || ev.code === 'NumpadSubtract') zoomAt(1 / 1.4, VW / 2, VH / 2);
    else if (ev.code === 'Digit0' || ev.code === 'Numpad0') resetZoom();
    else if (ev.code === 'KeyF') {
      vz.follow = !vz.follow;
      if (vz.follow && vz.zTo < 1.5) vz.zTo = 2.2;
      clampCentre();
      syncZoomUi();
    }
    else if (ev.code === 'KeyN') jumpError(1);
    else if (ev.code === 'KeyP') jumpError(-1);
    else if (ev.code === 'Digit1') setSpeed(0.25);
    else if (ev.code === 'Digit2') setSpeed(0.5);
    else if (ev.code === 'Digit3') setSpeed(0.75);
    else if (ev.code === 'Digit4') setSpeed(1);
  });

  // ---------------------------------------------------------------- loop
  function loop(ts) {
    const dt = lastTs ? Math.min(100, ts - lastTs) : 0;
    lastTs = ts;
    if (rep && RV.active()) {
      if (playing) {
        t += dt * speed * rep.meta.rate;
        if (stopAt !== null && t >= stopAt) {
          t = stopAt;
          playing = false;
          stopAt = null;
        }
        if (t > rep.proc.lastTime + 1500) playing = false;
      }
      if (walk) stepWalk(ts);
      syncAudio();
      const full = tlFull();
      t = Math.max(full.a, Math.min(full.b, t));
      playSounds();
      prevT = t;
      animateTimeline();
      stepZoom();
      drawViewer();
      drawTimeline();
      if (RV.shownPlaying !== playing) {
        RV.shownPlaying = playing;
        $('bPlay').innerHTML = UI.icon(playing ? 'pause' : 'play');
      }
      $('time').textContent = fmtS(t / rep.meta.rate) + ' / ' + fmtS(rep.proc.lastTime / rep.meta.rate);
    }
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- boot
  window.addEventListener('resize', () => RV.active() && resize());
  RV.resize = resize;
  RV.pause = () => {
    playing = false;
    media.aud.pause();
  };
  $('bPlay').innerHTML = UI.icon('play');
  $('zIn').onclick = () => zoomAt(1.4, VW / 2, VH / 2);
  $('zOut').onclick = () => zoomAt(1 / 1.4, VW / 2, VH / 2);
  $('zLab').onclick = resetZoom;
  $('zFollow').onclick = () => {
    vz.follow = !vz.follow;
    if (vz.follow && vz.zTo < 1.5) vz.zTo = 2.2;
    clampCentre();
    syncZoomUi();
  };
  syncZoomUi();
  wireOpts();
  requestAnimationFrame(loop);
})();

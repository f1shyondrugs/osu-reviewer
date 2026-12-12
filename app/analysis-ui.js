// Analysis page: replay picker, coaching tips, replay viewer with your cursor, charts.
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
  const COL = { great: '#5ec8ff', ok: '#7bd25a', meh: '#ffc94a', miss: '#ff4d5e', brk: '#c77dff', acc: '#ff66aa', mut: '#8f96b8', line: '#2c3046' };
  const CAUSE = {
    aim: 'Daneben geklickt', skipped: 'Note übersprungen', early: 'Viel zu früh', notelock: 'Notelock', late: 'Zu spät',
    noclick: 'Nicht geklickt', 'noclick-there': 'Nicht geklickt (Cursor war da)',
  };
  const RESLABEL = { great: '300', ok: '100', meh: '50', miss: 'Miss' };

  let rep = null; // analysis report
  let list = [];
  let currentId = null;
  let t = 0; // map time of the viewer
  let playing = false;
  let speed = 1;
  let stopAt = null;
  let focus = null; // { t, until } highlighted moment
  let activeTip = null;
  let errors = []; // times of mistakes for prev/next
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
  async function refreshList(selectId) {
    if (!api) return;
    const res = await api.listReplays();
    list = (res && res.replays) || [];
    const sel = $('pick');
    sel.innerHTML = '';
    if (!list.length) {
      const o = document.createElement('option');
      o.textContent = res && res.scanning ? 'Suche Replays …' : 'Keine Replays gefunden';
      sel.appendChild(o);
      if (res && res.scanning) setTimeout(() => refreshList(selectId), 1500);
      return;
    }
    for (const e of list) {
      const o = document.createElement('option');
      o.value = e.id;
      const d = new Date(e.date);
      const when = d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      o.textContent = when + ' · ' + (e.title ? e.title + ' [' + e.version + ']' : 'unbekannte Map') + ' · ' + (e.acc * 100).toFixed(2) + '%' + (e.miss ? ' · ' + e.miss + '×' : '') + (e.mods.length ? ' +' + e.mods.join('') : '');
      if (!e.hasMap) o.textContent += ' (Map fehlt)';
      sel.appendChild(o);
    }
    sel.value = selectId || currentId || list[0].id;
  }

  async function openId(id, seek) {
    if (!api || !id) return;
    currentId = id;
    if ($('pick').value !== id) {
      await refreshList(id);
    }
    const res = await api.loadReplay(id);
    if (!res || !res.ok) return showEmpty('Replay konnte nicht geladen werden.');
    if (!res.osu) return showEmpty('Zu diesem Replay ist die Beatmap nicht (mehr) installiert.');
    try {
      load(res.osr, res.osu, seek);
    } catch (e) {
      showEmpty('Analyse fehlgeschlagen: ' + (e && e.message));
    }
  }

  function load(osrBytes, osuText, seek) {
    const replay = R.parseOsr(osrBytes);
    const map = P.parseOsu(osuText);
    if (map.mode !== 0) return showEmpty('Nur osu!standard-Maps werden analysiert.');
    rep = A.analyze(map, replay);
    errors = [];
    for (const o of rep.objects) if (o.res && o.res !== 'great') errors.push(o.t);
    for (const e of rep.sliderEvents) if (e.kind !== 'tail') errors.push(e.t);
    errors.sort((a, b) => a - b);
    activeTip = null;
    playing = false;
    stopAt = null;
    focus = null;
    t = typeof seek === 'number' ? seek : rep.proc.firstTime - 1000;
    $('empty').classList.add('hidden');
    $('main').classList.remove('hidden');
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
    if (testTip !== null) {
      const withEx = rep.tips.filter((x) => x.examples.length);
      const tip = withEx[Math.min(testTip, withEx.length - 1)];
      const el = tip ? document.querySelectorAll('#tips .tip')[rep.tips.indexOf(tip)] : null;
      if (el) el.click();
    }
  }

  function showEmpty(msg) {
    if (api && api.anaStats) api.anaStats({ loaded: false, msg });
    rep = null;
    $('main').classList.add('hidden');
    $('empty').classList.remove('hidden');
    $('empty').querySelector('span').innerHTML = esc(msg);
  }

  // ------------------------------------------------------------- header
  function renderHeader() {
    const m = rep.meta;
    const c = rep.check.lazer;
    $('title').innerHTML = '<b>' + esc(m.artist + ' – ' + m.title + ' [' + m.diff + ']') + '</b><span>' +
      esc('von ' + m.creator + ' · ' + new Date(m.date).toLocaleString('de-DE') + ' · CS ' + m.cs.toFixed(1) + ' AR ' + m.ar.toFixed(1) + ' OD ' + m.od.toFixed(1) + ' · ' + fmt(m.duration)) + '</span>';
    $('chips').innerHTML =
      (m.mods.length ? '<span class="chip">+' + esc(m.mods.join('')) + '</span>' : '') +
      '<span class="chip">' + (m.acc * 100).toFixed(2) + ' %</span>' +
      '<span class="chip">' + m.combo + 'x</span>' +
      '<span class="chip g">' + c.great + '</span><span class="chip o">' + c.ok + '</span><span class="chip m">' + c.meh + '</span><span class="chip x">' + c.miss + ' ✕</span>';
  }

  // --------------------------------------------------------------- tips
  function renderTips() {
    const box = $('tips');
    box.innerHTML = '<h2>Deine größten Baustellen</h2>';
    const tips = rep.tips;
    if (!tips.length) box.innerHTML += '<div class="tip"><div class="hd"><span class="ic">✓</span><span class="tt">Keine auffälligen Fehler</span></div><div class="tx">Sauberes Play – weiter so.</div></div>';
    tips.forEach((tip, i) => {
      const el = document.createElement('div');
      el.className = 'tip' + (i === 0 ? ' top' : '');
      el.innerHTML = '<div class="hd"><span class="ic">' + esc(tip.icon) + '</span><span class="tt">' + esc(tip.title) + '</span></div><div class="tx">' + esc(tip.text) + '</div>' +
        (tip.examples.length ? '<div class="ex"><button data-d="-1">‹</button><span>Beispiel <b>1</b>/' + tip.examples.length + '</span><button data-d="1">›</button></div>' : '');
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

  function showMoment(time) {
    t = time - 900 * rep.meta.rate;
    stopAt = time + 450 * rep.meta.rate;
    focus = { t: time };
    if (speed > 0.5) setSpeed(0.5);
    playing = true;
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
      verdict = 'Autopilot – Aim nicht bewertet';
      cls = '';
    } else if (Am.n < 6) {
      verdict = 'Zu wenige Sprünge für eine Aussage';
      cls = '';
    } else if (Am.meanAlong >= 0.12 * r && tStat >= 2.5) {
      verdict = 'Ja – du überflickst (Ø ' + sign(Am.meanAlong) + ' px)';
      cls = 'bad';
    } else if (Am.meanAlong <= -0.12 * r && tStat <= -2.5) {
      verdict = 'Nein – eher zu kurz (Ø ' + sign(Am.meanAlong) + ' px)';
      cls = 'warn';
    } else {
      verdict = 'Nein – du landest im Schnitt mittig (Ø ' + sign(Am.meanAlong) + ' px)';
      cls = 'good';
    }
    const pct = (a) => (Am.n ? Math.round((100 * a) / Am.n) : 0) + ' %';
    const timingVerdict = m.mods.includes('RX') ? 'Relax – Timing nicht bewertet' : (Math.abs(T.mean) < 3 ? 'Gut getroffen' : 'Ø ' + Math.abs(T.mean).toFixed(1) + ' ms zu ' + (T.mean > 0 ? 'spät' : 'früh'));
    const causes = Object.keys(rep.misses.causes).sort((a, b) => rep.misses.causes[b] - rep.misses.causes[a]);
    const maxCause = causes.length ? rep.misses.causes[causes[0]] : 1;
    const S = rep.sliders;
    const c = rep.check;
    const keysBoth = m.keysUsed[1] > 10 && m.keysUsed[2] > 10;
    box.innerHTML =
      '<div class="card"><h2>Overflick?</h2><div class="verdict ' + cls + '">' + esc(verdict) + '</div>' +
      '<canvas id="cScatter" height="230"></canvas>' +
      '<div class="kv"><span>Sprünge ausgewertet</span><b>' + Am.n + '</b><span>Hinter der Mitte (zu weit)</span><b>' + pct(Am.over) + '</b>' +
      '<span>Vor der Mitte (zu kurz)</span><b>' + pct(Am.under) + '</b><span>Drüber hinaus + zurück</span><b>' + pct(Am.corrected) + '</b>' +
      '<span>Seitliche Streuung</span><b>±' + Am.sdAcross.toFixed(0) + ' px</b></div></div>' +
      '<div class="card"><h2>Nach Sprungweite</h2><canvas id="cBins" height="120"></canvas>' +
      (Am.horiz.n >= 4 && Am.vert.n >= 4 ? '<div class="kv"><span>Waagerecht (n=' + Am.horiz.n + ')</span><b>' + sign(Am.horiz.along) + ' px</b><span>Senkrecht (n=' + Am.vert.n + ')</span><b>' + sign(Am.vert.along) + ' px</b></div>' : '') + '</div>' +
      '<div class="card"><h2>Timing</h2><div class="verdict">' + esc(timingVerdict) + '</div><canvas id="cHist" height="130"></canvas>' +
      '<div class="kv"><span>Unstable Rate</span><b>' + T.ur.toFixed(0) + '</b><span>Früh / spät</span><b>' + T.early + ' / ' + T.late + '</b>' +
      (T.byCat.jump.n >= 5 ? '<span>Sprünge Ø</span><b>' + sign(T.byCat.jump.mean, 1) + ' ms</b>' : '') +
      (T.byCat.stream.n >= 5 ? '<span>Streams Ø</span><b>' + sign(T.byCat.stream.mean, 1) + ' ms</b>' : '') +
      (keysBoth ? '<span>Linke Taste Ø</span><b>' + sign(T.byKey[1].mean, 1) + ' ms</b><span>Rechte Taste Ø</span><b>' + sign(T.byKey[2].mean, 1) + ' ms</b>' : '<span>Tasten</span><b>nur eine benutzt</b>') +
      '</div></div>' +
      '<div class="card"><h2>Misses (' + rep.misses.n + ')</h2>' +
      (causes.length ? causes.map((k) => '<div class="kv"><span>' + esc(CAUSE[k] || k) + '</span><b>' + rep.misses.causes[k] + '</b></div><div class="bar"><i style="width:' + Math.round((100 * rep.misses.causes[k]) / maxCause) + '%"></i></div>').join('') : '<div class="mut">Keine Misses 🎉</div>') +
      '</div>' +
      '<div class="card"><h2>Slider (' + S.count + ')</h2><div class="kv"><span>Sliderbreaks</span><b>' + S.breaks + '</b><span>… zu früh losgelassen</span><b>' + S.released + '</b>' +
      '<span>… rausgerutscht</span><b>' + S.slipped + '</b><span>Sliderenden verpasst</span><b>' + S.tailMiss + '</b></div></div>' +
      '<div class="card mut" title="Die Analyse spielt dein Replay mit den Regeln von osu!lazer nach. Hier der Vergleich mit lazers eigenem Ergebnis.">' +
      '<h2>Abgleich mit osu!</h2>300/100/50/Miss laut osu!: ' + c.lazer.great + '/' + c.lazer.ok + '/' + c.lazer.meh + '/' + c.lazer.miss +
      '<br>Nachgerechnet: ' + c.sim.great + '/' + c.sim.ok + '/' + c.sim.meh + '/' + c.sim.miss + (c.spinners ? ' (' + c.spinners + ' Spinner nicht bewertet)' : '') + '</div>';
    drawScatter();
    drawBins();
    drawHist();
  }

  function prepCanvas(cv) {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth;
    const h = parseInt(cv.getAttribute('height'), 10);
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
    g.fillText('← zu kurz', 6, h - 8);
    g.textAlign = 'right';
    g.fillText('zu weit →', w - 6, h - 8);
    g.textAlign = 'center';
    g.fillText('Sprungrichtung →', cx, 13);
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
    cv.title = 'Wo du bei Sprüngen relativ zur Kreismitte klickst. Punkt anklicken = im Replay zeigen.';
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
    cv.title = 'Durchschnittliche Abweichung entlang der Sprungrichtung: rechts = zu weit (Overflick), links = zu kurz.';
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
    g.fillText('früh −' + span + ' ms', 0, h - 3);
    g.textAlign = 'right';
    g.fillText('spät +' + span + ' ms', w, h - 3);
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
    sc = Math.min(VW / (512 + 2 * pad), VH / (384 + 2 * pad));
    ox = (VW - 512 * sc) / 2;
    oy = (VH - 384 * sc) / 2;
    if (rep) {
      drawScatter();
      drawBins();
      drawHist();
    }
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
    // playfield
    g.strokeStyle = '#1d2030';
    g.lineWidth = 1;
    g.strokeRect(X(0), Y(0), 512 * sc, 384 * sc);

    const byIdx = new Map(rep.objects.map((o) => [o.i, o]));
    // ideal line between upcoming objects
    if ($('optIdeal').checked) {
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
      if ($('optTrail').checked) {
        const t0 = t - 260 * rep.meta.rate;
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
      const kx = X(512) + 14;
      const ky = Y(0);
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

    // info box: last judged object
    let last = null;
    for (const o of rep.objects) {
      const jt = o.press && !o.press.miss ? o.press.t : o.t + rep.windows.meh;
      if (jt <= t && jt > t - 1200) last = o;
    }
    if (last) {
      const lines = [];
      lines.push((last.kind === 'slider' ? 'Slider' : 'Kreis') + ' ' + (last.i + 1) + ' · ' + (last.res === 'miss' ? 'Miss – ' + (CAUSE[last.cause] || '') : RESLABEL[last.res]));
      if (last.off !== null && last.res !== 'miss') lines.push('Timing ' + sign(last.off, 1) + ' ms (' + (last.off < 0 ? 'früh' : 'spät') + ')');
      if (last.aim && last.cat === 'jump') {
        const al = last.aim.along;
        lines.push('Sprung ' + Math.round(last.D) + ' px · ' + (Math.abs(al) < 0.2 * r ? 'mittig' : al > 0 ? Math.round(al) + ' px zu weit' : Math.round(-al) + ' px zu kurz') + (last.aim.corrected ? ' · drüber + zurück' : ''));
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

  // ----------------------------------------------------------- timeline
  function tlRange() {
    const p = rep.proc;
    return { a: p.firstTime - 1000, b: p.lastTime + 1000 };
  }
  function drawTimeline() {
    const g = tg;
    g.clearRect(0, 0, TW, TH);
    if (!rep) return;
    const { a, b } = tlRange();
    const Xt = (v) => ((v - a) / (b - a)) * TW;
    const W = rep.timing.windows;
    const mid = TH / 2 + 4;
    const yOf = (off) => mid + (Math.max(-W.meh, Math.min(W.meh, off)) / W.meh) * (TH / 2 - 16);
    // sections
    for (const s of rep.sections) {
      g.fillStyle = 'rgba(255,102,170,0.10)';
      g.fillRect(Xt(s.start), 0, Xt(s.end) - Xt(s.start), TH);
    }
    for (const br of rep.proc.breaks || []) {
      g.fillStyle = 'rgba(255,255,255,0.03)';
      g.fillRect(Xt(br.start), 0, Xt(br.end) - Xt(br.start), TH);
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
    g.fillText('früh', 4, 22);
    g.fillText('spät', 4, TH - 14);
    g.fillStyle = COL.miss;
    g.fillText('Miss', TW - 30, 10);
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
  }
  let dragging = false;
  tc.addEventListener('mousedown', (ev) => {
    dragging = true;
    seekFromTimeline(ev);
  });
  window.addEventListener('mousemove', (ev) => dragging && seekFromTimeline(ev));
  window.addEventListener('mouseup', () => (dragging = false));

  // ----------------------------------------------------------- controls
  function setSpeed(s) {
    speed = s;
    for (const b of document.querySelectorAll('.sp')) b.classList.toggle('on', parseFloat(b.dataset.s) === s);
  }
  function jumpError(dir) {
    if (!rep || !errors.length) return;
    let target = null;
    if (dir > 0) target = errors.find((v) => v > t + 950 * rep.meta.rate + 5);
    else for (const v of errors) if (v < t + 900 * rep.meta.rate - 5) target = v;
    if (target === null || target === undefined) return;
    showMoment(target);
  }
  $('bPlay').onclick = () => {
    playing = !playing;
    stopAt = null;
  };
  $('bBack').onclick = () => (t -= 2000 * rep.meta.rate);
  $('bFwd').onclick = () => (t += 2000 * rep.meta.rate);
  $('bPrev').onclick = () => jumpError(-1);
  $('bNext').onclick = () => jumpError(1);
  for (const b of document.querySelectorAll('.sp')) b.onclick = () => setSpeed(parseFloat(b.dataset.s));
  window.addEventListener('keydown', (ev) => {
    if (!rep || ev.target.tagName === 'SELECT') return;
    if (ev.code === 'Space') {
      playing = !playing;
      stopAt = null;
      ev.preventDefault();
    } else if (ev.code === 'ArrowLeft') t -= (ev.shiftKey ? 5000 : 1000) * rep.meta.rate;
    else if (ev.code === 'ArrowRight') t += (ev.shiftKey ? 5000 : 1000) * rep.meta.rate;
    else if (ev.code === 'KeyN') jumpError(1);
    else if (ev.code === 'KeyP') jumpError(-1);
    else if (ev.code === 'Digit1') setSpeed(0.25);
    else if (ev.code === 'Digit2') setSpeed(0.5);
    else if (ev.code === 'Digit3') setSpeed(1);
  });
  $('pick').addEventListener('change', () => openId($('pick').value));

  // drag & drop of .osr files
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    $('drop').classList.remove('hidden');
  });
  window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) $('drop').classList.add('hidden');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop').classList.add('hidden');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const h = R.readHeader(bytes);
      const osu = api ? await api.loadMapByMd5(h.beatmapMd5) : null;
      if (!osu) return showEmpty('Die Beatmap zu diesem Replay ist nicht installiert.');
      currentId = null;
      load(bytes, osu);
    } catch (err) {
      showEmpty('Keine gültige osu!-Replay-Datei.');
    }
  });

  // ---------------------------------------------------------------- loop
  function loop(ts) {
    const dt = lastTs ? Math.min(100, ts - lastTs) : 0;
    lastTs = ts;
    if (rep) {
      if (playing) {
        t += dt * speed * rep.meta.rate;
        if (stopAt !== null && t >= stopAt) {
          t = stopAt;
          playing = false;
          stopAt = null;
        }
        if (t > rep.proc.lastTime + 1500) playing = false;
      }
      const { a, b } = tlRange();
      t = Math.max(a, Math.min(b, t));
      drawViewer();
      drawTimeline();
      $('bPlay').textContent = playing ? '⏸' : '▶';
      $('time').textContent = fmtS(t / rep.meta.rate) + ' / ' + fmtS(rep.proc.lastTime / rep.meta.rate) + (speed !== 1 ? ' · ' + speed + '×' : '');
    }
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- boot
  window.addEventListener('resize', resize);
  async function boot() {
    resize();
    requestAnimationFrame(loop);
    if (!api) return;
    const init = await api.anaInit();
    $('auto').checked = !!(init && init.autoAnalysis);
    if (init && typeof init.testTip === 'number') testTip = init.testTip;
    $('auto').onchange = () => api.setAnaSettings({ autoAnalysis: $('auto').checked });
    api.onAnaOpen((d) => {
      const id = d && typeof d === 'object' ? d.id : d;
      const seek = d && typeof d === 'object' ? d.seek : undefined;
      refreshList(id).then(() => {
        if (id) openId(id, seek);
      });
    });
    api.onAnaNew(() => refreshList());
    await refreshList();
  }
  boot();
})();

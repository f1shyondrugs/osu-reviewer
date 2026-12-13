// Renderer: song clock, beatmap loading, canvas drawing. Runs in Electron (window.trainer) or in a
// plain browser with ?demo=<url.osu> for development.
(function () {
  'use strict';
  const P = window.OsuParser;
  const api = window.trainer || null;
  const q = new URLSearchParams(location.search);
  const canvas = document.getElementById('view');
  const ctx = canvas.getContext('2d');

  const DEFAULTS = {
    offsetMs: 0,
    frameComp: true,
    approach: true,
    paths: true,
    cursor: true,
    numbers: true,
    hiddenPreview: false,
    viewAr: 0,
    timeline: true,
    frame: false,
    overlayFill: 0.12,
    overlayAlpha: 0.9,
    calibX: 0,
    calibY: 0,
    calibScale: 1,
    showOverlay: false,
  };
  let S = Object.assign({}, DEFAULTS);
  let mode = q.get('mode') === 'overlay' ? 'overlay' : 'window';
  let hotkeys = {};
  document.body.classList.add(mode);

  // ------------------------------------------------------------------ clock
  // Song time only arrives a few times per second, so we extrapolate between samples.
  class SongClock {
    constructor() {
      this.reset();
    }
    reset() {
      this.has = false;
      this.c = 0; // songTime = c + rate * localTime
      this.rate = 1;
      this.paused = true;
      this.frozen = 0;
      this.lastLive = 0;
      this.lastRecv = 0;
      this.interval = 150;
      this.stalls = 0;
      this.samples = [];
      this.resid = [];
      this.snaps = 0;
    }
    snap(live, recv) {
      this.c = live - this.rate * recv;
      this.samples.length = 0;
      this.paused = false;
      this.stalls = 0;
      this.snaps++;
    }
    push(live, recv, hint) {
      if (!isFinite(live) || !isFinite(recv)) return;
      if (!this.has) {
        this.has = true;
        if (hint > 0.1 && hint < 4) this.rate = hint;
        this.snap(live, recv);
        this.paused = true; // unknown until the time moves
        this.frozen = live;
      } else {
        const dRecv = recv - this.lastRecv;
        const dLive = live - this.lastLive;
        if (dRecv <= 0) return;
        this.interval += (Math.min(dRecv, 500) - this.interval) * 0.1;
        if (dLive === 0) {
          this.stalls++;
          this.lastRecv = recv;
          if (this.stalls >= 2 || this.paused) {
            this.paused = true;
            this.frozen = live;
            this.samples.length = 0;
          }
          return;
        }
        this.stalls = 0;
        if (this.paused || dRecv > 1000) {
          if (hint > 0.1 && hint < 4) this.rate = hint;
          this.snap(live, recv);
        } else {
          const err = live - (this.c + this.rate * recv);
          if (Math.abs(err) > 80) {
            this.snap(live, recv);
          } else {
            this.c += err * 0.12;
            this.resid.push(err);
            if (this.resid.length > 120) this.resid.shift();
          }
        }
      }
      this.lastLive = live;
      this.lastRecv = recv;
      const s = this.samples;
      s.push(recv, live);
      while (s.length > 4 && recv - s[0] > 2500) s.splice(0, 2);
      // playback-rate estimate from the slope of the last samples
      const span = recv - s[0];
      if (s.length >= 8 && span >= 700) {
        const slope = (live - s[1]) / span;
        let target;
        if (hint > 0.1 && hint < 4 && Math.abs(slope / hint - 1) < 0.04) target = hint;
        else if (span >= 1500) target = Math.round(slope * 100) / 100;
        else target = Math.round(slope * 20) / 20;
        if (target > 0.1 && target < 4 && Math.abs(target - this.rate) > 0.012) {
          this.rate = target;
          this.c = live - this.rate * recv;
        }
      }
    }
    now(t) {
      if (!this.has) return null;
      if (this.paused) return this.frozen;
      const cap = this.lastLive + this.rate * (this.interval * 1.5 + 25);
      return Math.min(this.c + this.rate * t, cap);
    }
    jitter() {
      const r = this.resid;
      if (!r.length) return 0;
      let sum = 0;
      for (let i = 0; i < r.length; i++) sum += r[i] * r[i];
      return Math.sqrt(sum / r.length);
    }
  }
  const clock = new SongClock();

  // ------------------------------------------------------------------ state
  let info = null; // last tosu message
  let connected = false;
  let osuDown = false;
  let wantChecksum = '';
  let loadToken = 0;
  let loading = false;
  let loadError = '';
  let map = null;
  let bm = null;
  let times = null;
  let beats = [];
  let modKeyCur = '';
  let modOptsCur = {};
  let minDelta = Infinity;
  let toast = '';
  let toastUntil = 0;
  const sliderCache = new Map();

  function showToast(text) {
    toast = String(text);
    toastUntil = performance.now() + 2600;
  }

  function modOpts(m) {
    const o = { hr: false, ez: false, mirrorX: false, mirrorY: false, cs: null, ar: null, hd: false };
    if (!m) return o;
    const arr = Array.isArray(m.array) ? m.array : [];
    const acr = arr.length
      ? arr.map((x) => String((x && x.acronym) || '').toUpperCase())
      : String(m.name || '').toUpperCase().match(/[A-Z0-9]{2}/g) || [];
    o.hr = acr.includes('HR');
    o.ez = acr.includes('EZ');
    o.hd = acr.includes('HD');
    for (const x of arr) {
      if (!x) continue;
      const a = String(x.acronym || '').toUpperCase();
      const s = x.settings || {};
      if (a === 'DA') {
        if (s.circle_size != null && isFinite(+s.circle_size)) o.cs = +s.circle_size;
        if (s.approach_rate != null && isFinite(+s.approach_rate)) o.ar = +s.approach_rate;
      } else if (a === 'MR') {
        const r = String(s.reflection == null ? 0 : s.reflection).toLowerCase();
        if (r === '1' || r === 'vertical') o.mirrorY = true;
        else if (r === '2' || r === 'both') o.mirrorX = o.mirrorY = true;
        else o.mirrorX = true;
      }
    }
    return o;
  }

  function reprocess() {
    if (!map) return;
    modOptsCur = modOpts(info && info.mods);
    modKeyCur = JSON.stringify(modOptsCur);
    bm = P.processBeatmap(map, modOptsCur);
    times = new Float64Array(bm.objects.length);
    for (let i = 0; i < times.length; i++) times[i] = bm.objects[i].time;
    beats = map.timingPoints.filter((t) => t.uninherited && t.beatLength > 0).sort((a, b) => a.time - b.time);
    sliderCache.clear();
  }

  function setMap(text) {
    try {
      map = P.parseOsu(text);
      reprocess();
      loadError = map.mode !== 0 ? 'Only osu!standard maps are shown' : '';
    } catch (e) {
      map = null;
      bm = null;
      loadError = 'Could not read the beatmap';
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function loadBeatmap(fetcher) {
    const cs = wantChecksum;
    const token = ++loadToken;
    map = null;
    bm = null;
    loading = true;
    loadError = '';
    for (let attempt = 0; attempt < 10; attempt++) {
      let res = null;
      try {
        res = await fetcher();
      } catch (e) {
        res = null;
      }
      if (token !== loadToken) return;
      // tosu can still serve the previous file for a moment -> wait for the matching hash
      if (res && res.ok && res.text && (res.md5 === cs || attempt >= 5)) {
        setMap(res.text);
        loading = false;
        return;
      }
      await sleep(250);
      if (token !== loadToken) return;
    }
    loading = false;
    loadError = 'Could not load the beatmap';
  }

  // Linux blocks tosu from reading osu!'s memory: explain it and offer the one-click fix
  const PTRACE_CMD = 'echo kernel.yama.ptrace_scope=0 | sudo tee /etc/sysctl.d/99-osu-reviewer.conf && sudo sysctl kernel.yama.ptrace_scope=0';
  let ptraceBox = null;
  function ptraceHelp(on) {
    if (on === !!ptraceBox || document.body.classList.contains('overlay')) return;
    if (!on) {
      ptraceBox.remove();
      ptraceBox = null;
      return;
    }
    ptraceBox = document.createElement('div');
    ptraceBox.id = 'ptraceHelp';
    ptraceBox.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:20;width:min(520px,88%);padding:22px 24px;border-radius:14px;background:#1f191d;border:1px solid rgba(255,102,171,.45);color:#f3eef1;font:14px/1.5 system-ui,sans-serif;box-shadow:0 24px 60px -20px rgba(0,0,0,.8)';
    ptraceBox.innerHTML = '<b style="font-size:17px">Linux is blocking the live view</b>' +
      '<p style="color:#b9aeb5;margin:8px 0 14px">The live view has to read osu!\'s memory, and your system does not allow that yet. Allowing it lets your own programs read each other\'s memory, which is the default on many distros. You only do this once.</p>' +
      '<button data-a="allow" style="background:#ff66ab;color:#1a0a12;border:0;border-radius:999px;padding:9px 18px;font-weight:700;cursor:pointer">Allow live view</button>' +
      '<span data-a="note" style="margin-left:12px;color:#b9aeb5"></span>' +
      '<p style="color:#b9aeb5;margin:16px 0 6px">Or run this in a terminal:</p>' +
      '<code style="display:block;user-select:all;-webkit-user-select:all;background:#120d10;border-radius:8px;padding:10px 12px;font-size:12px;word-break:break-all"></code>';
    ptraceBox.querySelector('code').textContent = PTRACE_CMD;
    const note = ptraceBox.querySelector('[data-a=note]');
    ptraceBox.querySelector('[data-a=allow]').onclick = () => {
      note.textContent = 'Waiting for your password …';
      api.allowLiveView().then((r) => {
        note.textContent = r && r.ok ? 'Done. Starting the live view …' : 'That did not work, use the command below.';
      });
    };
    canvas.parentElement.appendChild(ptraceBox);
  }

  function onTosu(d) {
    ptraceHelp(!!(d && d.ptrace));
    if (!d || !d.connected) {
      connected = false;
      osuDown = false;
      return;
    }
    connected = true;
    if (d.osu === false) {
      // tosu is reachable but osu! itself is closed
      if (!osuDown) {
        osuDown = true;
        info = null;
        wantChecksum = '';
        loadToken++;
        loading = false;
        loadError = '';
        map = null;
        bm = null;
        clock.reset();
      }
      return;
    }
    osuDown = false;
    info = d;
    const nowL = performance.now();
    let recv = nowL;
    if (typeof d.recv === 'number') {
      // main-process timestamp, converted to this process' clock (guarded against clock skew)
      const r = d.recv - performance.timeOrigin;
      const delta = nowL - r;
      if (delta < minDelta) minDelta = delta;
      // minDelta ~ offset between the two process clocks (plus the smallest IPC delay seen)
      if (Math.abs(minDelta) < 200) recv = Math.min(nowL, r + minDelta);
    }
    clock.push(d.live, recv, d.mods && d.mods.rate);
    if (d.checksum && d.checksum !== wantChecksum) {
      wantChecksum = d.checksum;
      loadBeatmap(() => api.fetchBeatmap());
    } else if (map && JSON.stringify(modOpts(d.mods)) !== modKeyCur) {
      reprocess();
    }
  }

  // ----------------------------------------------------------------- layout
  let W = 0;
  let H = 0;
  let dpr = 1;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  const TL_H = 62;
  const HUD_H = 44;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    layout();
  }

  function layout() {
    let s;
    let cx;
    let cy;
    if (mode === 'overlay') {
      // osu!lazer: playfield container = 80% of the screen, 4:3 fit, 8 osu!px lower during gameplay
      const pw = Math.min(W * 0.8, (H * 0.8 * 4) / 3);
      s = (pw / 512) * S.calibScale;
      cx = W / 2 + S.calibX;
      cy = H / 2 + 8 * (pw / 512) + S.calibY;
    } else {
      const top = HUD_H;
      const bottom = S.timeline ? TL_H + 8 : 8;
      const pad = 64;
      s = Math.min(W / (512 + pad * 2), (H - top - bottom) / (384 + pad * 2));
      cx = W / 2;
      cy = top + (H - top - bottom) / 2;
    }
    if (!(s > 0)) s = 0.01;
    if (s !== scale) sliderCache.clear();
    scale = s;
    ox = cx - 256 * s;
    oy = cy - 192 * s;
  }

  // ---------------------------------------------------------------- helpers
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  const dark = (c, f) => [Math.round(c[0] * f), Math.round(c[1] * f), Math.round(c[2] * f)];
  const X = (x) => ox + x * scale;
  const Y = (y) => oy + y * scale;
  const tmp = [0, 0];
  const tmp2 = [0, 0];

  function lowerBound(arr, v) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function viewPreempt() {
    return S.viewAr > 0 ? P.preemptFor(S.viewAr) : bm.preempt;
  }

  // alpha of an object before its hit time
  function appearAlpha(o, t, pre, hidden) {
    const x = t - (o.time - pre);
    if (x <= 0) return 0;
    if (hidden) {
      const fi = pre * 0.4;
      if (x < fi) return x / fi;
      return clamp(1 - (x - fi) / (pre * 0.3), 0, 1);
    }
    return clamp(x / (400 * Math.min(1, pre / 450)), 0, 1);
  }

  function fillAlpha() {
    return mode === 'overlay' ? S.overlayFill : 0.9;
  }

  function sliderSprite(o) {
    const fa = fillAlpha();
    let s = sliderCache.get(o.index);
    if (s && s.fa === fa) return s;
    const path = o.path;
    const r = bm.radius;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < path.xs.length; i++) {
      if (path.xs[i] < minX) minX = path.xs[i];
      if (path.xs[i] > maxX) maxX = path.xs[i];
      if (path.ys[i] < minY) minY = path.ys[i];
      if (path.ys[i] > maxY) maxY = path.ys[i];
    }
    const pad = r + 3;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    let k = scale * dpr;
    const limit = 9e6;
    if (w * k * h * k > limit) k = Math.sqrt(limit / (w * h));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(w * k));
    cv.height = Math.max(1, Math.ceil(h * k));
    const c = cv.getContext('2d');
    c.setTransform(k, 0, 0, k, (pad - minX) * k, (pad - minY) * k);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.beginPath();
    c.moveTo(path.xs[0], path.ys[0]);
    for (let i = 1; i < path.xs.length; i++) c.lineTo(path.xs[i], path.ys[i]);
    c.lineWidth = r * 2;
    c.strokeStyle = 'rgba(255,255,255,0.95)';
    c.stroke();
    c.globalCompositeOperation = 'destination-out';
    c.lineWidth = r * 2 * 0.87;
    c.strokeStyle = '#000';
    c.stroke();
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = rgba(dark(o.colour, 0.42), Math.min(1, fa * 0.92));
    c.stroke();
    s = { cv, x: minX - pad, y: minY - pad, w, h, fa };
    sliderCache.set(o.index, s);
    return s;
  }

  function drawCircleShape(x, y, r, colour, alpha, number) {
    if (alpha <= 0.003) return;
    const fa = fillAlpha();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.9, 0, Math.PI * 2);
    ctx.fillStyle = rgba(dark(colour, 0.78), fa);
    ctx.fill();
    ctx.lineWidth = r * 0.13;
    ctx.strokeStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, y, r * 0.93, 0, Math.PI * 2);
    ctx.stroke();
    if (number && S.numbers) {
      ctx.font = '700 ' + Math.max(8, r * 0.95) + 'px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (fa < 0.5) {
        ctx.lineWidth = Math.max(2, r * 0.12);
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(number, x, y + r * 0.04);
      }
      ctx.fillStyle = '#fff';
      ctx.fillText(number, x, y + r * 0.04);
    }
    ctx.globalAlpha = 1;
  }

  function drawApproach(o, t, pre, x, y, r) {
    const x0 = t - (o.time - pre);
    if (x0 <= 0 || t >= o.time) return;
    const p = x0 / pre;
    const a = clamp(x0 / Math.min(800 * Math.min(1, pre / 450), pre), 0, 1) * 0.9;
    ctx.globalAlpha = a;
    ctx.lineWidth = Math.max(1.5, r * 0.085);
    ctx.strokeStyle = rgba(o.colour, 1);
    ctx.beginPath();
    ctx.arc(x, y, r * (1 + 3 * (1 - p)), 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // circle (or slider head) incl. hit burst
  function drawHead(o, t, pre, hidden, x, y, r) {
    if (t < o.time) {
      drawCircleShape(x, y, r, o.colour, appearAlpha(o, t, pre, hidden), o.number);
    } else if (!hidden) {
      const k = (t - o.time) / 180;
      if (k < 1) {
        const e = 1 - (1 - k) * (1 - k);
        drawCircleShape(x, y, r * (1 + 0.38 * e), o.colour, (1 - k) * 0.9, null);
      }
    }
  }

  function drawArrow(px, py, dx, dy, r, alpha) {
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const s = r * 0.42;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(2, r * 0.16);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(px - ux * s * 0.4 - uy * s, py - uy * s * 0.4 + ux * s);
    ctx.lineTo(px + ux * s * 0.8, py + uy * s * 0.8);
    ctx.lineTo(px - ux * s * 0.4 + uy * s, py - uy * s * 0.4 - ux * s);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawSlider(o, t, pre, hidden) {
    const so = o.stackOffset * scale;
    const r = bm.radius * scale;
    // body
    let a;
    if (t > o.endTime) a = clamp(1 - (t - o.endTime) / 200, 0, 1);
    else if (hidden) {
      const fiEnd = o.time - pre + pre * 0.4;
      a = t < fiEnd ? appearAlpha(o, t, pre, false) : clamp(1 - (t - fiEnd) / Math.max(1, o.endTime - fiEnd), 0, 1);
      if (t < fiEnd) a = clamp((t - (o.time - pre)) / (pre * 0.4), 0, 1);
    } else a = appearAlpha(o, t, pre, false);
    if (a > 0.003) {
      const sp = sliderSprite(o);
      ctx.globalAlpha = a;
      ctx.drawImage(sp.cv, X(sp.x) + so, Y(sp.y) + so, sp.w * scale, sp.h * scale);
      ctx.globalAlpha = 1;
    }
    const active = t >= o.time && t <= o.endTime;
    const span = o.spanDuration > 0 ? clamp(Math.floor((t - o.time) / o.spanDuration), 0, o.spans - 1) : 0;
    let frac = o.spanDuration > 0 ? clamp((t - o.time) / o.spanDuration - span, 0, 1) : 0;
    if (span % 2 === 1) frac = 1 - frac;
    // ticks of the current span that are still ahead of the ball
    if (a > 0.003 && t <= o.endTime && o.ticks.length) {
      ctx.globalAlpha = a * 0.85;
      ctx.fillStyle = '#fff';
      for (let i = 0; i < o.ticks.length; i++) {
        const f = o.ticks[i];
        if (t >= o.time && (span % 2 === 0 ? f <= frac : f >= frac)) continue;
        P.pathAt(o.path, f, tmp);
        ctx.beginPath();
        ctx.arc(X(tmp[0]) + so, Y(tmp[1]) + so, Math.max(2, r * 0.11), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    // reverse arrows
    if (o.spans > 1 && a > 0.003 && t <= o.endTime) {
      const n = o.path.xs.length;
      let endLeft = false;
      let startLeft = false;
      for (let k = span; k < o.spans - 1; k++) {
        if (k % 2 === 0) endLeft = true;
        else startLeft = true;
      }
      if (endLeft && n >= 2) {
        drawArrow(X(o.path.xs[n - 1]) + so, Y(o.path.ys[n - 1]) + so, o.path.xs[n - 2] - o.path.xs[n - 1], o.path.ys[n - 2] - o.path.ys[n - 1], r, a);
      }
      if (startLeft && n >= 2 && t >= o.time) {
        drawArrow(X(o.path.xs[0]) + so, Y(o.path.ys[0]) + so, o.path.xs[1] - o.path.xs[0], o.path.ys[1] - o.path.ys[0], r, a);
      }
    }
    // head
    drawHead(o, t, pre, hidden, X(o.x) + so, Y(o.y) + so, r);
    // ball + follow circle
    if (active) {
      P.pathAt(o.path, frac, tmp);
      const bx = X(tmp[0]) + so;
      const by = Y(tmp[1]) + so;
      ctx.globalAlpha = 0.95;
      ctx.beginPath();
      ctx.arc(bx, by, r * 0.86, 0, Math.PI * 2);
      ctx.fillStyle = rgba(o.colour, Math.max(0.25, fillAlpha()));
      ctx.fill();
      ctx.lineWidth = r * 0.13;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = Math.max(1.5, r * 0.07);
      ctx.beginPath();
      ctx.arc(bx, by, r * 2.0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  function drawSpinner(o, t, pre) {
    const a = t <= o.endTime ? clamp((t - (o.time - pre)) / 300, 0, 1) : clamp(1 - (t - o.endTime) / 200, 0, 1);
    if (a <= 0.003) return;
    const cx = X(256);
    const cy = Y(192);
    const p = o.endTime > o.time ? clamp((t - o.time) / (o.endTime - o.time), 0, 1) : 1;
    ctx.globalAlpha = a * 0.8;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = Math.max(2, 3 * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, 170 * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#ffd166';
    ctx.beginPath();
    ctx.arc(cx, cy, (20 + 150 * (1 - p)) * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '700 ' + Math.max(10, 22 * scale) + 'px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SPIN', cx, cy);
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------- cursor + paths
  const SPIN_R = 55;
  function spinPos(o, t, out) {
    const ang = (clamp(t, o.time, o.endTime) - o.time) * 0.019;
    out[0] = 256 + Math.cos(ang) * SPIN_R;
    out[1] = 192 + Math.sin(ang) * SPIN_R;
    return out;
  }
  function startPos(o, out) {
    if (o.kind === 'spinner') return spinPos(o, o.time, out);
    out[0] = o.x + o.stackOffset;
    out[1] = o.y + o.stackOffset;
    return out;
  }
  function endPos(o, out) {
    if (o.kind === 'spinner') return spinPos(o, o.endTime, out);
    out[0] = o.endX + o.stackOffset;
    out[1] = o.endY + o.stackOffset;
    return out;
  }
  const MAX_TRAVEL = 480;
  function travel(prev, next, t) {
    // 0..1 progress of the ideal movement from prev's end to next's start
    const gap = next.time - prev.endTime;
    if (gap <= 0) return 1;
    const start = Math.max(prev.endTime, next.time - MAX_TRAVEL);
    const u = clamp((t - start) / (next.time - start), 0, 1);
    return gap < 150 ? u : 1 - (1 - u) * (1 - u);
  }
  function cursorAt(t, out) {
    const objs = bm.objects;
    const n = objs.length;
    if (!n) return null;
    let i = lowerBound(times, t + 1e-9) - 1; // last object with time <= t
    if (i < 0) return startPos(objs[0], out);
    const o = objs[i];
    if (t <= o.endTime) {
      if (o.kind === 'slider') {
        P.sliderPosAt(o, t, out);
        out[0] += o.stackOffset;
        out[1] += o.stackOffset;
        return out;
      }
      if (o.kind === 'spinner') return spinPos(o, t, out);
      return startPos(o, out);
    }
    const nx = objs[i + 1];
    if (!nx) return endPos(o, out);
    const f = travel(o, nx, t);
    endPos(o, out);
    const ax = out[0];
    const ay = out[1];
    startPos(nx, out);
    out[0] = ax + (out[0] - ax) * f;
    out[1] = ay + (out[1] - ay) * f;
    return out;
  }

  function drawPaths(vis, t, pre) {
    const r = bm.radius;
    ctx.lineCap = 'round';
    for (let v = 0; v < vis.length; v++) {
      const o = vis[v];
      if (o.index === 0 || t >= o.time) continue;
      const prev = bm.objects[o.index - 1];
      const a = clamp((t - (o.time - pre)) / (400 * Math.min(1, pre / 450)), 0, 1);
      if (a <= 0.003) continue;
      endPos(prev, tmp);
      startPos(o, tmp2);
      let ax = tmp[0];
      let ay = tmp[1];
      const bx = tmp2[0];
      const by = tmp2[1];
      // the part the ideal cursor already travelled disappears
      if (t > prev.endTime) {
        const f = travel(prev, o, t);
        ax += (bx - ax) * f;
        ay += (by - ay) * f;
      }
      const dx = bx - ax;
      const dy = by - ay;
      const d = Math.sqrt(dx * dx + dy * dy);
      const cutA = t > prev.endTime ? 0 : r;
      if (d <= cutA + r + 2) continue;
      const ux = dx / d;
      const uy = dy / d;
      const x1 = X(ax + ux * cutA);
      const y1 = Y(ay + uy * cutA);
      const x2 = X(bx - ux * r);
      const y2 = Y(by - uy * r);
      const same = !o.comboStart;
      ctx.globalAlpha = a * (same ? 0.62 : 0.4);
      ctx.strokeStyle = same ? '#ffffff' : '#9fd8ff';
      ctx.lineWidth = Math.max(1.5, scale * 1.3);
      ctx.setLineDash(same ? [] : [scale * 5, scale * 5]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      // direction chevron in the middle of longer jumps
      if (d - cutA - r > r * 2.2) {
        ctx.setLineDash([]);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const s = Math.max(4, scale * 4.5);
        ctx.beginPath();
        ctx.moveTo(mx - ux * s - uy * s * 0.8, my - uy * s + ux * s * 0.8);
        ctx.lineTo(mx, my);
        ctx.lineTo(mx - ux * s + uy * s * 0.8, my - uy * s - ux * s * 0.8);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function drawCursor(t) {
    if (t < bm.firstTime - 3000 || t > bm.lastTime + 600) return;
    const r = Math.max(4, bm.radius * scale * 0.24);
    const step = 9 * (clock.rate || 1);
    for (let k = 9; k >= 1; k--) {
      if (!cursorAt(t - k * step, tmp)) return;
      ctx.globalAlpha = 0.5 * (1 - k / 10);
      ctx.fillStyle = '#ffe14d';
      ctx.beginPath();
      ctx.arc(X(tmp[0]), Y(tmp[1]), r * (1 - k / 14), 0, Math.PI * 2);
      ctx.fill();
    }
    if (!cursorAt(t, tmp)) return;
    const x = X(tmp[0]);
    const y = Y(tmp[1]);
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = '#ffe14d';
    ctx.beginPath();
    ctx.arc(x, y, r * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(1, r * 0.22);
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }

  // ---------------------------------------------------------------- hud etc.
  function fmtTime(ms) {
    const neg = ms < 0;
    const s = Math.floor(Math.abs(ms) / 1000);
    return (neg ? '-' : '') + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  let platform = '';
  let tosuMissing = false;
  let flatpak = false;
  function statusText() {
    if (!api && !demo) return 'No data source';
    if (!connected && platform === 'darwin') return 'Live view needs tosu, which only exists for Windows and Linux – replay analysis works without it';
    if (!connected && tosuMissing && flatpak) return 'Waiting for tosu … (Flatpak: start tosu on your system – see the website)';
    if (!connected && tosuMissing) return 'Waiting for tosu … (not found – run tools/setup-tosu)';
    if (!connected) return 'Waiting for tosu …';
    if (ptraceBox) return 'Linux is blocking the live view';
    if (osuDown) return 'Waiting for osu! (start the game)';
    if (loading) return 'Loading beatmap …';
    if (loadError) return loadError;
    if (!bm) return 'No beatmap detected';
    return '';
  }

  function drawHud(t) {
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '600 15px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#e8e8f0';
    let title = 'osu! Reviewer';
    if (info && info.title) title = (info.artist ? info.artist + ' – ' : '') + info.title + (info.diff ? ' [' + info.diff + ']' : '');
    const maxW = W - 330;
    let shown = title;
    while (shown.length > 8 && ctx.measureText(shown).width > maxW) shown = shown.slice(0, -2);
    if (shown !== title) shown += '…';
    ctx.fillText(shown, 14, 15);
    ctx.font = '13px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#8f96b8';
    const parts = [];
    if (bm) {
      parts.push('AR ' + +bm.ar.toFixed(1), 'CS ' + +bm.cs.toFixed(1));
      if (info && info.mods && info.mods.name) parts.push(info.mods.name);
      if (Math.abs(clock.rate - 1) > 0.005) parts.push(clock.rate.toFixed(2) + '×');
      if (S.hiddenPreview) parts.push('Hidden preview');
      if (S.viewAr > 0) parts.push('Preview AR ' + S.viewAr);
      if (S.offsetMs) parts.push('Offset ' + (S.offsetMs > 0 ? '+' : '') + S.offsetMs + ' ms');
    }
    const pp = info && info.pp;
    if (pp && pp.active && pp.mode === 'run') parts.push(pp.now + 'pp' + (!pp.result && pp.fc > pp.now ? ' (FC ' + pp.fc + ')' : ''));
    if (pp && pp.active && pp.mode === 'map') parts.push('SS ' + pp.scale[3] + 'pp');
    if (pp && pp.total) parts.push('total ' + pp.total.toLocaleString('en-US') + 'pp' + (pp.gain ? ' (' + (pp.gain > 0 ? '+' : '') + pp.gain + ')' : ''));
    const st = statusText();
    if (st) parts.push(st);
    else if (clock.paused) parts.push('paused');
    ctx.fillText(parts.join('  ·  '), 14, 34);
    if (bm && t != null) {
      ctx.textAlign = 'right';
      ctx.fillStyle = '#e8e8f0';
      ctx.font = '600 15px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(fmtTime(t) + ' / ' + fmtTime(bm.lastTime), W - 52, 15);
      ctx.font = '12px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#6b7190';
      ctx.fillText(bm.counts.total + ' objects · jitter ' + clock.jitter().toFixed(1) + ' ms', W - 52, 34);
      // progress
      const p = clamp((t - bm.firstTime) / Math.max(1, bm.lastTime - bm.firstTime), 0, 1);
      ctx.fillStyle = '#1c1f30';
      ctx.fillRect(0, HUD_H - 3, W, 3);
      ctx.fillStyle = '#ff66aa';
      ctx.fillRect(0, HUD_H - 3, W * p, 3);
    }
  }

  function drawTimeline(t) {
    const y0 = H - TL_H;
    const mid = y0 + TL_H / 2 + 2;
    ctx.fillStyle = '#10121c';
    ctx.fillRect(0, y0, W, TL_H);
    ctx.fillStyle = '#262a3d';
    ctx.fillRect(0, y0, W, 1);
    const nowX = Math.round(W * 0.18);
    const ahead = 2000;
    const pxMs = (W - nowX) / ahead;
    const tMin = t - nowX / pxMs;
    const tMax = t + ahead;
    // beat grid
    if (beats.length) {
      let bi = 0;
      while (bi + 1 < beats.length && beats[bi + 1].time <= t) bi++;
      for (let b = bi; b < beats.length && beats[b].time < tMax; b++) {
        const tp = beats[b];
        const until = b + 1 < beats.length ? Math.min(tMax, beats[b + 1].time) : tMax;
        let k = Math.max(0, Math.ceil((tMin - tp.time) / tp.beatLength));
        if (tp.beatLength < 40) break;
        for (; tp.time + k * tp.beatLength < until; k++) {
          const x = nowX + (tp.time + k * tp.beatLength - t) * pxMs;
          ctx.fillStyle = k % 4 === 0 ? '#3a4060' : '#222638';
          ctx.fillRect(Math.round(x), y0 + 6, 1, TL_H - 12);
        }
      }
    }
    const objs = bm.objects;
    let i = lowerBound(times, tMin - bm.maxDuration);
    for (; i < objs.length && objs[i].time <= tMax; i++) {
      const o = objs[i];
      if (o.endTime < tMin) continue;
      const x = nowX + (o.time - t) * pxMs;
      const past = o.endTime < t;
      ctx.globalAlpha = past ? 0.28 : 1;
      if (o.kind !== 'circle') {
        const x2 = nowX + (o.endTime - t) * pxMs;
        ctx.strokeStyle = o.kind === 'spinner' ? '#8f96b8' : rgba(o.colour, 0.75);
        ctx.lineWidth = 9;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, mid);
        ctx.lineTo(Math.max(x, x2), mid);
        ctx.stroke();
        if (o.kind === 'slider' && o.spans > 1) {
          ctx.fillStyle = '#fff';
          for (let k = 1; k < o.spans; k++) {
            const xr = nowX + (o.time + o.spanDuration * k - t) * pxMs;
            ctx.fillRect(xr - 1, mid - 7, 2, 14);
          }
        }
      }
      if (o.kind !== 'spinner') {
        ctx.beginPath();
        ctx.arc(x, mid, 7.5, 0, Math.PI * 2);
        ctx.fillStyle = rgba(o.colour, 1);
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(nowX - 1, y0 + 3, 2, TL_H - 6);
  }

  function drawToast(now) {
    if (now > toastUntil) return;
    const a = clamp((toastUntil - now) / 400, 0, 1);
    ctx.font = '600 16px "Segoe UI", system-ui, sans-serif';
    const w = ctx.measureText(toast).width + 28;
    const x = W / 2 - w / 2;
    const y = mode === 'overlay' ? 18 : HUD_H + 12;
    ctx.globalAlpha = a * 0.88;
    ctx.fillStyle = '#12141f';
    ctx.beginPath();
    ctx.roundRect(x, y, w, 34, 9);
    ctx.fill();
    ctx.globalAlpha = a;
    ctx.fillStyle = '#ffd166';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(toast, W / 2, y + 17);
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ frame
  let frameInt = 16.7;
  let lastTs = 0;
  let frames = 0;
  let fps = 0;
  let fpsAt = 0;
  let visCount = 0;
  let lastT = null;
  const vis = [];

  function frame(ts) {
    requestAnimationFrame(frame);
    // inside the reviewer the live view is a tab: do not draw while another tab is shown
    if (window.LiveHost && !window.LiveHost.active()) return;
    const now = performance.now();
    if (lastTs) {
      const d = ts - lastTs;
      if (d > 2 && d < 60) frameInt += (d - frameInt) * 0.05;
    }
    lastTs = ts;
    frames++;
    if (now - fpsAt >= 1000) {
      fps = (frames * 1000) / (now - fpsAt);
      frames = 0;
      fpsAt = now;
      report();
    }
    let t = demoFreeze != null ? demoFreeze : clock.now(now + (S.frameComp ? frameInt : 0));
    if (t != null) t += S.offsetMs;
    lastT = t;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const overlay = mode === 'overlay';
    if (!overlay) {
      // playfield frame
      ctx.strokeStyle = '#1c1f30';
      ctx.lineWidth = 1;
      ctx.strokeRect(X(0) + 0.5, Y(0) + 0.5, 512 * scale, 384 * scale);
    } else if (S.frame) {
      ctx.strokeStyle = 'rgba(255,209,102,0.9)';
      ctx.lineWidth = 2;
      ctx.strokeRect(X(0), Y(0), 512 * scale, 384 * scale);
      ctx.beginPath();
      ctx.moveTo(X(256) - 14, Y(192));
      ctx.lineTo(X(256) + 14, Y(192));
      ctx.moveTo(X(256), Y(192) - 14);
      ctx.lineTo(X(256), Y(192) + 14);
      ctx.stroke();
    }

    const master = String(overlay ? S.overlayAlpha : 1);
    if (canvas.style.opacity !== master) canvas.style.opacity = master;

    visCount = 0;
    if (bm && t != null && map && map.mode === 0) {
      const pre = viewPreempt();
      const hidden = S.hiddenPreview;
      const objs = bm.objects;
      vis.length = 0;
      let i = lowerBound(times, t - bm.maxDuration - 400);
      for (; i < objs.length && objs[i].time - pre <= t; i++) {
        if (objs[i].endTime + 400 >= t) vis.push(objs[i]);
      }
      visCount = vis.length;
      if (sliderCache.size > 80) {
        const lo = vis.length ? vis[0].index : 0;
        const hi = vis.length ? vis[vis.length - 1].index : 0;
        for (const k of sliderCache.keys()) if (k < lo || k > hi) sliderCache.delete(k);
      }
      if (S.paths) drawPaths(vis, t, pre);
      const r = bm.radius * scale;
      for (let v = vis.length - 1; v >= 0; v--) {
        const o = vis[v];
        if (o.kind === 'slider') drawSlider(o, t, pre, hidden);
        else if (o.kind === 'spinner') drawSpinner(o, t, pre);
        else drawHead(o, t, pre, hidden, X(o.x + o.stackOffset), Y(o.y + o.stackOffset), r);
      }
      if (S.approach && !hidden) {
        for (let v = vis.length - 1; v >= 0; v--) {
          const o = vis[v];
          if (o.kind === 'spinner') continue;
          drawApproach(o, t, pre, X(o.x + o.stackOffset), Y(o.y + o.stackOffset), r);
        }
      }
      if (S.cursor) drawCursor(t);
      if (!overlay && S.timeline) drawTimeline(t);
    }
    if (!overlay) drawHud(t);
    else {
      const st = statusText();
      if (st && now < overlayHintUntil) {
        ctx.font = '600 14px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(255,209,102,0.9)';
        ctx.fillText('osu! Trainer: ' + st, 12, 10);
      }
    }
    drawToast(now);
  }
  let overlayHintUntil = performance.now() + 15000;

  function report() {
    if (!api || !api.stats) return;
    api.stats({
      mode,
      fps: Math.round(fps),
      connected,
      status: statusText(),
      state: info ? info.state : '',
      checksum: wantChecksum,
      title: info ? info.title : '',
      mapLoaded: !!bm,
      objects: bm ? bm.counts.total : 0,
      maxCombo: bm ? bm.maxCombo : 0,
      songTime: lastT == null ? null : Math.round(lastT),
      live: info ? info.live : null,
      rate: clock.rate,
      paused: clock.paused,
      jitterMs: +clock.jitter().toFixed(2),
      intervalMs: Math.round(clock.interval),
      snaps: clock.snaps,
      visible: visCount,
      scale: +scale.toFixed(4),
      origin: [Math.round(ox * 10) / 10, Math.round(oy * 10) / 10],
      size: [W, H],
      frameMs: +frameInt.toFixed(2),
    });
  }

  // --------------------------------------------------------------- settings
  const FIELDS = [
    ['h', 'Display'],
    ['paths', 'Paths between objects', 'bool'],
    ['cursor', 'Ghost cursor (ideal path)', 'bool'],
    ['approach', 'Approach circles', 'bool'],
    ['numbers', 'Combo numbers', 'bool'],
    ['hiddenPreview', 'Hidden preview (what HD looks like)', 'bool'],
    ['timeline', 'Timing bar at the bottom', 'bool'],
    ['viewAr', 'Preview AR (0 = map AR)', 'range', 0, 10, 0.5],
    ['h', 'Timing'],
    ['offsetMs', 'Offset in ms (+ = show earlier)', 'range', -150, 150, 1],
    ['frameComp', 'Compensate frame latency', 'bool'],
    ['h', 'Overlay'],
    ['showOverlay', 'Show overlay on top of the game', 'bool'],
    ['overlayAlpha', 'Opacity', 'range', 0.2, 1, 0.05],
    ['overlayFill', 'Circle fill', 'range', 0, 1, 0.02],
    ['frame', 'Show calibration frame', 'bool'],
    ['calibX', 'X offset (px)', 'range', -200, 200, 1],
    ['calibY', 'Y offset (px)', 'range', -200, 200, 1],
    ['calibScale', 'Scale', 'range', 0.8, 1.2, 0.005],
  ];
  const panel = document.getElementById('panel');
  const gear = document.getElementById('gear');
  const inputs = {};

  function buildPanel() {
    panel.textContent = '';
    for (const f of FIELDS) {
      if (f[0] === 'h') {
        const h = document.createElement('h3');
        h.textContent = f[1];
        panel.appendChild(h);
        continue;
      }
      const label = document.createElement('label');
      const input = document.createElement('input');
      if (f[2] === 'bool') {
        input.type = 'checkbox';
        label.appendChild(input);
        label.appendChild(document.createTextNode(f[1]));
        input.addEventListener('change', () => change(f[0], input.checked));
      } else {
        label.className = 'range';
        const span = document.createElement('span');
        span.textContent = f[1];
        const val = document.createElement('b');
        input.type = 'range';
        input.min = f[3];
        input.max = f[4];
        input.step = f[5];
        label.appendChild(span);
        label.appendChild(val);
        label.appendChild(input);
        input._val = val;
        input.addEventListener('input', () => change(f[0], parseFloat(input.value)));
      }
      inputs[f[0]] = input;
      panel.appendChild(label);
    }
    const keys = document.createElement('div');
    keys.className = 'keys';
    const names = { window: 'Separate live window', overlay: 'Overlay on/off', display: 'Live window to next monitor', overlayDisplay: 'Overlay to next monitor', paths: 'Paths on/off', hidden: 'Hidden preview', offsetUp: 'Offset +5 ms', offsetDown: 'Offset −5 ms', analysis: 'Analyse last play' };
    const h = document.createElement('h3');
    h.textContent = 'Hotkeys (global)';
    keys.appendChild(h);
    for (const k of Object.keys(names)) {
      if (!hotkeys[k]) continue;
      const row = document.createElement('div');
      const kbd = document.createElement('kbd');
      kbd.textContent = hotkeys[k];
      row.appendChild(kbd);
      row.appendChild(document.createTextNode('  ' + names[k]));
      keys.appendChild(row);
    }
    panel.appendChild(keys);
    syncPanel();
  }

  function syncPanel() {
    for (const k of Object.keys(inputs)) {
      const input = inputs[k];
      if (input.type === 'checkbox') input.checked = !!S[k];
      else {
        if (document.activeElement !== input) input.value = S[k];
        input._val.textContent = String(+(+S[k]).toFixed(3));
      }
    }
  }

  function applySettings(s) {
    const before = S;
    S = Object.assign({}, DEFAULTS, s || {});
    if (before.overlayFill !== S.overlayFill) sliderCache.clear();
    layout();
    syncPanel();
  }

  function change(key, value) {
    const patch = {};
    patch[key] = value;
    applySettings(Object.assign({}, S, patch));
    if (api) api.setSettings(patch);
  }

  gear.addEventListener('click', () => panel.classList.toggle('hidden'));
  window.addEventListener('keydown', (e) => {
    if (window.LiveHost && !window.LiveHost.active()) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    if (e.key === 's' || e.key === 'S') panel.classList.toggle('hidden');
  });
  window.addEventListener('resize', resize);
  if (window.LiveHost) window.LiveHost.resize = resize;

  // ------------------------------------------------------------------- boot
  let demo = q.get('demo');
  let demoFreeze = null;

  async function boot() {
    resize();
    buildPanel();
    if (api) {
      const init = await api.getInit();
      mode = init.mode === 'overlay' ? 'overlay' : 'window';
      document.body.classList.remove('window', 'overlay');
      document.body.classList.add(mode);
      hotkeys = init.hotkeys || {};
      platform = init.platform || '';
      tosuMissing = !!init.tosuMissing;
      flatpak = !!init.flatpak;
      buildPanel();
      applySettings(init.settings);
      resize();
      api.onSettings(applySettings);
      api.onToast(showToast);
      api.onTosu(onTosu);
    } else if (demo) {
      // development: simulated tosu feed
      const set = q.get('set');
      if (set) {
        const patch = {};
        for (const kv of set.split(',')) {
          const [k, v] = kv.split(':');
          patch[k] = v === 'true' ? true : v === 'false' ? false : parseFloat(v);
        }
        applySettings(patch);
      }
      const text = await (await fetch(demo)).text();
      const rate = parseFloat(q.get('rate') || '1');
      const poll = parseFloat(q.get('poll') || '150');
      const start = parseFloat(q.get('start') || '0');
      const mods = { name: q.get('mods') || '', array: [], rate };
      const pm = P.parseOsu(text);
      info = { connected: true, state: 'play', title: pm.title, artist: pm.artist, diff: pm.diffName, mods, live: start };
      connected = true;
      setMap(text);
      if (q.get('freeze') != null) demoFreeze = parseFloat(q.get('freeze'));
      const t0 = performance.now();
      setInterval(() => {
        const n = performance.now();
        const live = Math.round(start + (n - t0) * rate);
        info.live = live;
        setTimeout(() => clock.push(live, performance.now(), rate), Math.random() * 6);
      }, poll);
    }
    requestAnimationFrame(frame);
  }
  boot();
})();

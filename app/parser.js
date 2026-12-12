// osu!standard beatmap parser + processing (curves, stacking, ticks, combo colours).
// Works in Node (tests) and in the browser (renderer).
(function (exports) {
  'use strict';

  const PLAYFIELD_W = 512;
  const PLAYFIELD_H = 384;
  const DEFAULT_COLOURS = [
    [255, 192, 0],
    [0, 202, 0],
    [18, 124, 255],
    [242, 24, 57],
  ];

  // ---------------------------------------------------------------- parsing

  function parseOsu(text) {
    const lines = String(text).replace(/^﻿/, '').split(/\r?\n/);
    const map = {
      version: 14,
      general: {},
      metadata: {},
      difficulty: {},
      timingPoints: [],
      colours: [],
      breaks: [],
      rawObjects: [],
    };
    const head = (lines[0] || '').match(/osu file format v(\d+)/);
    if (head) map.version = parseInt(head[1], 10);

    let section = '';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.startsWith('//')) continue;
      const sec = line.match(/^\[(\w+)\]\s*$/);
      if (sec) {
        section = sec[1];
        continue;
      }
      if (section === 'General' || section === 'Metadata' || section === 'Difficulty') {
        const idx = line.indexOf(':');
        if (idx < 0) continue;
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        const target = section === 'General' ? map.general : section === 'Metadata' ? map.metadata : map.difficulty;
        target[key] = val;
      } else if (section === 'Events') {
        const p = line.split(',');
        if (p[0] === '2' || p[0] === 'Break') {
          const s = parseFloat(p[1]);
          const e = parseFloat(p[2]);
          if (isFinite(s) && isFinite(e)) map.breaks.push({ start: s, end: e });
        }
      } else if (section === 'TimingPoints') {
        const p = line.split(',');
        if (p.length < 2) continue;
        const time = parseFloat(p[0]);
        const beatLength = parseFloat(p[1]);
        if (!isFinite(time) || isNaN(beatLength)) continue;
        // old formats have no "uninherited" column -> everything is uninherited
        const uninherited = p.length > 6 ? p[6].trim() !== '0' : true;
        map.timingPoints.push({ time, beatLength, uninherited });
      } else if (section === 'Colours') {
        const m = line.match(/^Combo(\d+)\s*:\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
        if (m) map.colours.push({ n: parseInt(m[1], 10), rgb: [+m[2], +m[3], +m[4]] });
      } else if (section === 'HitObjects') {
        map.rawObjects.push(line);
      }
    }
    map.colours.sort((a, b) => a.n - b.n);
    map.colours = map.colours.map((c) => c.rgb);

    const d = map.difficulty;
    const num = (v, def) => {
      const f = parseFloat(v);
      return isFinite(f) ? f : def;
    };
    map.cs = num(d.CircleSize, 5);
    map.od = num(d.OverallDifficulty, 5);
    map.hp = num(d.HPDrainRate, 5);
    map.ar = num(d.ApproachRate, map.od); // very old maps: AR = OD
    map.sliderMultiplier = num(d.SliderMultiplier, 1.4);
    map.sliderTickRate = num(d.SliderTickRate, 1);
    map.stackLeniency = num(map.general.StackLeniency, 0.7);
    map.mode = parseInt(map.general.Mode || '0', 10) || 0;
    map.title = map.metadata.Title || '';
    map.artist = map.metadata.Artist || '';
    map.diffName = map.metadata.Version || '';
    map.creator = map.metadata.Creator || '';
    return map;
  }

  // ----------------------------------------------------------------- curves

  function dist(ax, ay, bx, by) {
    const dx = ax - bx;
    const dy = ay - by;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function bezierSegment(pts, out) {
    // pts: [[x,y],...] control points of one bezier segment
    const n = pts.length;
    if (n === 1) {
      out.push(pts[0][0], pts[0][1]);
      return;
    }
    if (n === 2) {
      out.push(pts[0][0], pts[0][1], pts[1][0], pts[1][1]);
      return;
    }
    let poly = 0;
    for (let i = 1; i < n; i++) poly += dist(pts[i][0], pts[i][1], pts[i - 1][0], pts[i - 1][1]);
    const steps = Math.max(8, Math.min(400, Math.ceil(poly / 3)));
    const bx = new Float64Array(n);
    const by = new Float64Array(n);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      for (let i = 0; i < n; i++) {
        bx[i] = pts[i][0];
        by[i] = pts[i][1];
      }
      for (let k = n - 1; k > 0; k--) {
        for (let i = 0; i < k; i++) {
          bx[i] = bx[i] + (bx[i + 1] - bx[i]) * t;
          by[i] = by[i] + (by[i + 1] - by[i]) * t;
        }
      }
      out.push(bx[0], by[0]);
    }
  }

  function bezierPath(pts, out) {
    // repeated control points split the curve into segments
    let start = 0;
    for (let i = 0; i < pts.length; i++) {
      const last = i === pts.length - 1;
      const split = !last && pts[i][0] === pts[i + 1][0] && pts[i][1] === pts[i + 1][1];
      if (last || split) {
        bezierSegment(pts.slice(start, i + 1), out);
        start = i + 1;
      }
    }
  }

  function circularArc(pts, out) {
    const [a, b, c] = pts;
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if (Math.abs(d) < 1e-3) return false; // collinear -> caller falls back to bezier
    const aSq = a[0] * a[0] + a[1] * a[1];
    const bSq = b[0] * b[0] + b[1] * b[1];
    const cSq = c[0] * c[0] + c[1] * c[1];
    const cx = (aSq * (b[1] - c[1]) + bSq * (c[1] - a[1]) + cSq * (a[1] - b[1])) / d;
    const cy = (aSq * (c[0] - b[0]) + bSq * (a[0] - c[0]) + cSq * (b[0] - a[0])) / d;
    const r = dist(a[0], a[1], cx, cy);
    if (!isFinite(r) || r > 1e5) return false;
    const thetaStart = Math.atan2(a[1] - cy, a[0] - cx);
    let thetaEnd = Math.atan2(c[1] - cy, c[0] - cx);
    while (thetaEnd < thetaStart) thetaEnd += 2 * Math.PI;
    let dir = 1;
    let range = thetaEnd - thetaStart;
    // decide direction: is b on the same side as the arc?
    const orthoX = c[1] - a[1];
    const orthoY = -(c[0] - a[0]);
    if (orthoX * (b[0] - a[0]) + orthoY * (b[1] - a[1]) < 0) {
      dir = -1;
      range = 2 * Math.PI - range;
    }
    const n = 2 * r <= 0.1 ? 2 : Math.max(2, Math.ceil(range / (2 * Math.acos(1 - 0.1 / r))));
    const count = Math.min(n, 1000);
    for (let i = 0; i < count; i++) {
      const th = thetaStart + (dir * i * range) / (count - 1);
      out.push(cx + Math.cos(th) * r, cy + Math.sin(th) * r);
    }
    return true;
  }

  function catmullPath(pts, out) {
    const n = pts.length;
    for (let i = 0; i < n - 1; i++) {
      const v1 = i > 0 ? pts[i - 1] : pts[i];
      const v2 = pts[i];
      const v3 = i < n - 1 ? pts[i + 1] : [v2[0] * 2 - v1[0], v2[1] * 2 - v1[1]];
      const v4 = i < n - 2 ? pts[i + 2] : [v3[0] * 2 - v2[0], v3[1] * 2 - v2[1]];
      const steps = 30;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const t2 = t * t;
        const t3 = t2 * t;
        const f = (p1, p2, p3, p4) =>
          0.5 * (2 * p2 + (-p1 + p3) * t + (2 * p1 - 5 * p2 + 4 * p3 - p4) * t2 + (-p1 + 3 * p2 - 3 * p3 + p4) * t3);
        out.push(f(v1[0], v2[0], v3[0], v4[0]), f(v1[1], v2[1], v3[1], v4[1]));
      }
    }
  }

  // Builds a polyline (flat [x0,y0,x1,y1,...]) with cumulative lengths, cut/extended to pixelLength.
  function buildPath(segments, pixelLength) {
    let flat = [];
    for (const seg of segments) {
      const pts = seg.points;
      if (pts.length < 2) continue;
      const out = [];
      if (seg.type === 'L') {
        for (const p of pts) out.push(p[0], p[1]);
      } else if (seg.type === 'P' && pts.length === 3) {
        if (!circularArc(pts, out)) bezierPath(pts, out);
      } else if (seg.type === 'C') {
        catmullPath(pts, out);
      } else {
        bezierPath(pts, out);
      }
      flat = flat.concat(out);
    }
    if (flat.length < 4) {
      const p = segments.length && segments[0].points.length ? segments[0].points[0] : [0, 0];
      flat = [p[0], p[1], p[0], p[1]];
    }
    // dedupe + cumulative length
    const xs = [flat[0]];
    const ys = [flat[1]];
    const cum = [0];
    for (let i = 2; i < flat.length; i += 2) {
      const d = dist(flat[i], flat[i + 1], xs[xs.length - 1], ys[ys.length - 1]);
      if (d < 1e-4) continue;
      xs.push(flat[i]);
      ys.push(flat[i + 1]);
      cum.push(cum[cum.length - 1] + d);
    }
    let total = cum[cum.length - 1];
    if (!(pixelLength > 0)) pixelLength = total;
    if (xs.length < 2) {
      xs.push(xs[0]);
      ys.push(ys[0]);
      cum.push(0);
      total = 0;
      pixelLength = 0;
    } else if (total > pixelLength) {
      // cut
      let i = cum.length - 1;
      while (i > 1 && cum[i - 1] >= pixelLength) i--;
      const segLen = cum[i] - cum[i - 1];
      const f = segLen > 0 ? (pixelLength - cum[i - 1]) / segLen : 0;
      const nx = xs[i - 1] + (xs[i] - xs[i - 1]) * f;
      const ny = ys[i - 1] + (ys[i] - ys[i - 1]) * f;
      xs.length = i;
      ys.length = i;
      cum.length = i;
      xs.push(nx);
      ys.push(ny);
      cum.push(pixelLength);
    } else if (total < pixelLength) {
      // extend the last segment in its direction
      const i = xs.length - 1;
      const segLen = cum[i] - cum[i - 1];
      if (segLen > 0) {
        const ext = pixelLength - total;
        const ux = (xs[i] - xs[i - 1]) / segLen;
        const uy = (ys[i] - ys[i - 1]) / segLen;
        xs[i] += ux * ext;
        ys[i] += uy * ext;
        cum[i] = pixelLength;
      } else {
        pixelLength = total;
      }
    }
    return { xs, ys, cum, length: pixelLength };
  }

  // position on path at distance fraction p (0..1); writes into out [x,y]
  function pathAt(path, p, out) {
    const cum = path.cum;
    const n = cum.length;
    if (p <= 0 || n < 2) {
      out[0] = path.xs[0];
      out[1] = path.ys[0];
      return out;
    }
    if (p >= 1) {
      out[0] = path.xs[n - 1];
      out[1] = path.ys[n - 1];
      return out;
    }
    const target = p * path.length;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= target) lo = mid;
      else hi = mid;
    }
    const seg = cum[hi] - cum[lo];
    const f = seg > 0 ? (target - cum[lo]) / seg : 0;
    out[0] = path.xs[lo] + (path.xs[hi] - path.xs[lo]) * f;
    out[1] = path.ys[lo] + (path.ys[hi] - path.ys[lo]) * f;
    return out;
  }

  // ------------------------------------------------------------- processing

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function preemptFor(ar) {
    if (ar > 5) return 1200 - (750 * (ar - 5)) / 5;
    if (ar < 5) return 1200 + (600 * (5 - ar)) / 5;
    return 1200;
  }

  function radiusFor(cs) {
    return ((64 * (1 - (0.7 * (cs - 5)) / 5)) / 2) * 1.00041;
  }

  // opts: { hr, ez, mirrorX, mirrorY, cs, ar } (cs/ar = explicit overrides, e.g. Difficulty Adjust)
  function processBeatmap(map, opts) {
    opts = opts || {};
    let cs = map.cs;
    let ar = map.ar;
    if (opts.cs != null) cs = opts.cs;
    if (opts.ar != null) ar = opts.ar;
    if (opts.hr) {
      cs = Math.min(cs * 1.3, 10);
      ar = Math.min(ar * 1.4, 10);
    }
    if (opts.ez) {
      cs *= 0.5;
      ar *= 0.5;
    }
    const flipY = !!opts.hr !== !!opts.mirrorY;
    const flipX = !!opts.mirrorX;
    const fx = (x) => (flipX ? PLAYFIELD_W - x : x);
    const fy = (y) => (flipY ? PLAYFIELD_H - y : y);

    const radius = radiusFor(cs);
    const preempt = preemptFor(ar);
    const fadeIn = 400 * Math.min(1, preempt / 450);

    // timing lookup (stable order so an inherited point after an uninherited one at the same time wins)
    const tps = map.timingPoints
      .map((t, i) => ({ t, i }))
      .sort((a, b) => a.t.time - b.t.time || a.i - b.i)
      .map((o) => o.t);
    const firstUninherited = tps.find((t) => t.uninherited && t.beatLength > 0);
    const baseBeat = firstUninherited ? firstUninherited.beatLength : 500;
    let tpIdx = 0;
    let curBeat = baseBeat;
    let curSv = 1;
    function timingAt(time) {
      while (tpIdx < tps.length && tps[tpIdx].time <= time) {
        const tp = tps[tpIdx++];
        if (tp.uninherited) {
          if (tp.beatLength > 0) curBeat = tp.beatLength;
          curSv = 1;
        } else {
          curSv = tp.beatLength < 0 ? clamp(-100 / tp.beatLength, 0.1, 10) : 1;
        }
      }
    }

    const objects = [];
    const raw = map.rawObjects
      .map((line) => line.split(','))
      .filter((p) => p.length >= 4 && isFinite(parseFloat(p[2])));
    // file order is time order in valid maps; keep a stable sort for safety
    raw.sort((a, b) => parseFloat(a[2]) - parseFloat(b[2]));

    let maxCombo = 0;
    let nCircles = 0;
    let nSliders = 0;
    let nSpinners = 0;
    const tmp = [0, 0];

    for (const p of raw) {
      const x = fx(parseFloat(p[0]));
      const y = fy(parseFloat(p[1]));
      const time = parseFloat(p[2]);
      const type = parseInt(p[3], 10) || 0;
      const o = {
        kind: 'circle',
        x,
        y,
        time,
        endTime: time,
        endX: x,
        endY: y,
        newCombo: (type & 4) !== 0,
        comboSkip: (type >> 4) & 7,
        stack: 0,
      };
      if (type & 2 && p.length >= 8) {
        o.kind = 'slider';
        timingAt(time);
        const tokens = p[5].split('|');
        const segments = [];
        let cur = { type: 'B', points: [[x, y]] };
        let first = true;
        for (const tok of tokens) {
          if (/^[A-Za-z]/.test(tok)) {
            const letter = tok[0].toUpperCase();
            if (first) {
              cur.type = letter;
            } else {
              const lastPt = cur.points[cur.points.length - 1];
              segments.push(cur);
              cur = { type: letter, points: [lastPt] };
            }
            first = false;
            continue;
          }
          first = false;
          const xy = tok.split(':');
          const px = parseFloat(xy[0]);
          const py = parseFloat(xy[1]);
          if (isFinite(px) && isFinite(py)) cur.points.push([fx(px), fy(py)]);
        }
        segments.push(cur);
        o.spans = Math.max(1, parseInt(p[6], 10) || 1);
        const pixelLength = Math.max(0, parseFloat(p[7]) || 0);
        o.path = buildPath(segments, pixelLength);
        const velocity = (100 * map.sliderMultiplier * curSv) / curBeat; // px per ms
        o.spanDuration = velocity > 0 ? o.path.length / velocity : 0;
        o.endTime = time + o.spanDuration * o.spans;
        pathAt(o.path, o.spans % 2 === 1 ? 1 : 0, tmp);
        o.endX = tmp[0];
        o.endY = tmp[1];
        // ticks (fractions of one span)
        o.ticks = [];
        const len = Math.min(100000, o.path.length);
        let tickDist = (100 * map.sliderMultiplier * curSv) / map.sliderTickRate;
        if (map.version < 8) tickDist /= curSv;
        tickDist = clamp(tickDist, 0, len);
        const minFromEnd = velocity * 10;
        if (tickDist > 0 && len > 0) {
          for (let d = tickDist; d <= len; d += tickDist) {
            if (d >= len - minFromEnd) break;
            o.ticks.push(d / len);
          }
        }
        maxCombo += 1 + o.ticks.length * o.spans + (o.spans - 1) + 1;
        nSliders++;
      } else if (type & 8) {
        o.kind = 'spinner';
        o.x = o.endX = PLAYFIELD_W / 2;
        o.y = o.endY = PLAYFIELD_H / 2;
        o.endTime = Math.max(time, parseFloat(p[5]) || time);
        maxCombo += 1;
        nSpinners++;
      } else {
        maxCombo += 1;
        nCircles++;
      }
      objects.push(o);
    }

    // combo numbers + colours
    const colours = map.colours.length ? map.colours : DEFAULT_COLOURS;
    let comboIdx = -1;
    let inCombo = 0;
    let forceNew = true;
    for (const o of objects) {
      if (o.kind === 'spinner') {
        forceNew = true;
        o.number = 0;
        o.colour = [255, 255, 255];
        o.comboStart = false;
        continue;
      }
      if (o.newCombo || forceNew) {
        comboIdx += 1 + (o.newCombo ? o.comboSkip : 0);
        inCombo = 0;
        o.comboStart = true;
      } else {
        o.comboStart = false;
      }
      forceNew = false;
      inCombo++;
      o.number = inCombo;
      // stable/lazer quirk: the first combo uses the 2nd colour, Combo1 comes last
      o.colour = colours[(comboIdx + 1) % colours.length];
    }

    applyStacking(objects, map, preempt, radius);

    let maxDuration = 0;
    for (let i = 0; i < objects.length; i++) {
      objects[i].index = i;
      const dur = objects[i].endTime - objects[i].time;
      if (dur > maxDuration) maxDuration = dur;
    }

    return {
      objects,
      radius,
      preempt,
      fadeIn,
      cs,
      ar,
      maxCombo,
      maxDuration,
      counts: { circles: nCircles, sliders: nSliders, spinners: nSpinners, total: objects.length },
      firstTime: objects.length ? objects[0].time : 0,
      lastTime: objects.length ? objects[objects.length - 1].endTime : 0,
      breaks: map.breaks,
    };
  }

  function applyStacking(objects, map, preempt, radius) {
    const STACK_DISTANCE = 3;
    const threshold = preempt * map.stackLeniency;
    const n = objects.length;
    if (map.version >= 6) {
      for (let i = n - 1; i > 0; i--) {
        let k = i;
        let oi = objects[i];
        if (oi.stack !== 0 || oi.kind === 'spinner') continue;
        if (oi.kind === 'circle') {
          while (--k >= 0) {
            const on = objects[k];
            if (on.kind === 'spinner') continue;
            if (oi.time - on.endTime > threshold) break;
            if (on.kind === 'slider' && dist(on.endX, on.endY, oi.x, oi.y) < STACK_DISTANCE) {
              const offset = oi.stack - on.stack + 1;
              for (let j = k + 1; j <= i; j++) {
                const oj = objects[j];
                if (dist(on.endX, on.endY, oj.x, oj.y) < STACK_DISTANCE) oj.stack -= offset;
              }
              break;
            }
            if (dist(on.x, on.y, oi.x, oi.y) < STACK_DISTANCE) {
              on.stack = oi.stack + 1;
              oi = on;
            }
          }
        } else if (oi.kind === 'slider') {
          while (--k >= 0) {
            const on = objects[k];
            if (on.kind === 'spinner') continue;
            if (oi.time - on.time > threshold) break;
            if (dist(on.endX, on.endY, oi.x, oi.y) < STACK_DISTANCE) {
              on.stack = oi.stack + 1;
              oi = on;
            }
          }
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const cur = objects[i];
        if (cur.stack !== 0 && cur.kind !== 'slider') continue;
        let startTime = cur.endTime;
        let sliderStack = 0;
        for (let j = i + 1; j < n; j++) {
          const oj = objects[j];
          if (oj.time - threshold > startTime) break;
          if (dist(oj.x, oj.y, cur.x, cur.y) < STACK_DISTANCE) {
            cur.stack++;
            startTime = oj.endTime;
          } else if (dist(oj.x, oj.y, cur.endX, cur.endY) < STACK_DISTANCE) {
            sliderStack++;
            oj.stack -= sliderStack;
            startTime = oj.endTime;
          }
        }
      }
    }
    const scale = radius / 64;
    for (const o of objects) {
      o.stackOffset = o.stack * scale * -6.4;
    }
  }

  // Position of the slider ball at absolute time t (stack offset NOT applied).
  function sliderPosAt(o, t, out) {
    if (o.spanDuration <= 0) {
      out[0] = o.x;
      out[1] = o.y;
      return out;
    }
    let prog = clamp((t - o.time) / o.spanDuration, 0, o.spans);
    let span = Math.floor(prog);
    if (span >= o.spans) span = o.spans - 1;
    let f = prog - span;
    if (span % 2 === 1) f = 1 - f;
    return pathAt(o.path, f, out);
  }

  exports.parseOsu = parseOsu;
  exports.processBeatmap = processBeatmap;
  exports.pathAt = pathAt;
  exports.sliderPosAt = sliderPosAt;
  exports.preemptFor = preemptFor;
  exports.radiusFor = radiusFor;
  exports.PLAYFIELD_W = PLAYFIELD_W;
  exports.PLAYFIELD_H = PLAYFIELD_H;
})(typeof module !== 'undefined' && module.exports ? module.exports : (window.OsuParser = {}));

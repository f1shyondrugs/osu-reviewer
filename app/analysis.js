// Gameplay analysis: replays a recorded play (.osr frames) against the beatmap with osu!lazer's
// judgement rules and measures timing, aim (overflick / underaim) and slider mistakes.
// Rules follow osu!lazer (StartTimeOrderedHitPolicy, OsuHitWindows, SliderInputManager).
// Works in Node (tests) and in the browser (analysis page). Needs parser.js (OsuParser).
(function (exports, Parser) {
  'use strict';

  const FOLLOW_AREA = 2.4;
  const TAIL_LENIENCY = -36;

  // ------------------------------------------------------------- helpers
  function diffRange(d, min, mid, max) {
    if (d > 5) return mid + ((max - mid) * (d - 5)) / 5;
    if (d < 5) return mid - ((mid - min) * (5 - d)) / 5;
    return mid;
  }
  function hitWindows(od) {
    return {
      great: Math.floor(diffRange(od, 80, 50, 20)) - 0.5,
      ok: Math.floor(diffRange(od, 140, 100, 60)) - 0.5,
      meh: Math.floor(diffRange(od, 200, 150, 100)) - 0.5,
      miss: 400,
    };
  }
  function resultFor(w, off) {
    const a = Math.abs(off);
    if (a <= w.great) return 'great';
    if (a <= w.ok) return 'ok';
    if (a <= w.meh) return 'meh';
    if (a <= w.miss) return 'miss';
    return null;
  }
  const hyp = Math.hypot;
  function mean(a) {
    if (!a.length) return 0;
    let s = 0;
    for (const v of a) s += v;
    return s / a.length;
  }
  function sd(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    let s = 0;
    for (const v of a) s += (v - m) * (v - m);
    return Math.sqrt(s / a.length);
  }
  function median(a) {
    if (!a.length) return 0;
    const b = a.slice().sort((p, q) => p - q);
    const i = b.length >> 1;
    return b.length % 2 ? b[i] : (b[i - 1] + b[i]) / 2;
  }
  function fmtTime(ms) {
    const neg = ms < 0;
    ms = Math.abs(ms);
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return (neg ? '-' : '') + m + ':' + String(s).padStart(2, '0');
  }
  function round(v, d) {
    const f = 10 ** (d || 0);
    return Math.round(v * f) / f;
  }

  // Mods of the replay -> beatmap processing options.
  function modOptions(map, rep) {
    const names = rep.modNames || [];
    const st = rep.modSettings || {};
    const has = (a) => names.includes(a);
    const o = { hr: has('HR'), ez: has('EZ'), mirrorX: false, mirrorY: false, rate: rep.rate || 1, od: map.od, names };
    const da = st.DA || {};
    if (has('DA')) {
      if (typeof da.circle_size === 'number') o.cs = da.circle_size;
      if (typeof da.approach_rate === 'number') o.ar = da.approach_rate;
      if (typeof da.overall_difficulty === 'number') o.od = da.overall_difficulty;
    }
    if (has('MR')) {
      // lazer OsuModMirror.Reflection: 0 = horizontal, 1 = vertical, 2 = both
      const r = st.MR && st.MR.reflection !== undefined ? st.MR.reflection : 0;
      const v = typeof r === 'string' ? r.toLowerCase() : r;
      o.mirrorX = v === 0 || v === 2 || v === 'horizontal' || v === 'both';
      o.mirrorY = v === 1 || v === 2 || v === 'vertical' || v === 'both';
    }
    if (o.hr) o.od = Math.min(o.od * 1.4, 10);
    if (o.ez) o.od *= 0.5;
    return o;
  }

  // ------------------------------------------------------------ analysis
  function analyze(map, rep) {
    const mo = modOptions(map, rep);
    const proc = Parser.processBeatmap(map, { hr: mo.hr, ez: mo.ez, mirrorX: mo.mirrorX, mirrorY: mo.mirrorY, cs: mo.cs, ar: mo.ar });
    const r = proc.radius;
    const win = hitWindows(mo.od);
    const rate = mo.rate;
    const F = rep.frames;
    const N = F.n;

    // last frame at or before time t
    function frameAt(t) {
      let lo = 0;
      let hi = N - 1;
      if (N === 0 || F.t[0] > t) return -1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (F.t[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    }
    function cursorAt(t) {
      const i = frameAt(t);
      return i < 0 ? null : { x: F.x[i], y: F.y[i], k: F.k[i] };
    }

    // key presses (left = 1, right = 2; stable K1/K2 set these bits too)
    const presses = [];
    let prevK = 0;
    for (let i = 0; i < N; i++) {
      const k = F.k[i] & 3;
      const down = k & ~prevK;
      if (down & 1) presses.push({ t: F.t[i], x: F.x[i], y: F.y[i], bit: 1, fi: i, use: null });
      if (down & 2) presses.push({ t: F.t[i], x: F.x[i], y: F.y[i], bit: 2, fi: i, use: null });
      prevK = k;
    }
    const keysUsed = { 1: 0, 2: 0 };
    for (const p of presses) keysUsed[p.bit]++;

    // one record per beatmap object
    const recs = proc.objects.map((o, i) => ({
      i, kind: o.kind, t: o.time, end: o.endTime, x: o.x + o.stackOffset, y: o.y + o.stackOffset,
      result: null, off: null, press: null, judgeT: null, cause: null, forced: false, notelocks: [], earlyShakes: [],
    }));
    const heads = recs.filter((h) => h.kind !== 'spinner');
    heads.forEach((h, k) => (h.hi = k));

    // ---- hit circles / slider heads (lazer StartTimeOrderedHitPolicy)
    let expPtr = 0;
    function judge(h, res, off, p, t) {
      h.result = res;
      h.off = off;
      h.press = p;
      h.judgeT = t;
    }
    function expire(time) {
      while (expPtr < heads.length && heads[expPtr].t + win.meh < time) {
        const h = heads[expPtr++];
        if (!h.result) judge(h, 'miss', null, null, h.t + win.meh);
      }
    }
    for (const p of presses) {
      expire(p.t);
      let target = null;
      for (let j = expPtr; j < heads.length && heads[j].t - proc.preempt <= p.t; j++) {
        const h = heads[j];
        if (h.result) continue;
        if (hyp(p.x - h.x, p.y - h.y) <= r) {
          target = h;
          break;
        }
      }
      if (!target) {
        p.use = 'none';
        continue;
      }
      const off = p.t - target.t;
      const res = resultFor(win, off);
      const blocking = target.hi > 0 ? heads[target.hi - 1] : null;
      if (blocking && !(blocking.result && blocking.judgeT <= p.t) && p.t < blocking.t && blocking.t < target.t) {
        p.use = 'notelock';
        target.notelocks.push(p);
        continue;
      }
      if (!res) {
        p.use = 'early-shake';
        target.earlyShakes.push(p);
        continue;
      }
      p.use = 'hit';
      p.target = target.i;
      judge(target, res, off, p, p.t);
      if (res === 'miss') target.cause = off < 0 ? 'early' : 'late';
      for (let k = target.hi - 1; k >= 0 && heads[k].t >= target.t - 5000; k--) {
        const h = heads[k];
        if (!h.result) {
          judge(h, 'miss', null, null, p.t);
          h.forced = true;
        }
      }
    }
    expire(Infinity);

    // ---- sliders: ticks, repeats, tail (lazer SliderInputManager)
    const tmp = [0, 0];
    let ticksHit = 0;
    let ticksTotal = 0;
    let tailsHit = 0;
    for (const h of heads) {
      if (h.kind !== 'slider') continue;
      const o = proc.objects[h.i];
      const so = o.stackOffset;
      const ball = (t) => {
        Parser.sliderPosAt(o, t, tmp);
        return [tmp[0] + so, tmp[1] + so];
      };
      const nested = [];
      for (let s = 0; s < o.spans; s++) {
        const s0 = o.time + s * o.spanDuration;
        const list = s % 2 === 0 ? o.ticks : o.ticks.slice().reverse();
        for (const f of list) nested.push({ kind: 'tick', t: s0 + (s % 2 === 0 ? f : 1 - f) * o.spanDuration });
        if (s < o.spans - 1) nested.push({ kind: 'repeat', t: s0 + o.spanDuration });
      }
      nested.sort((a, b) => a.t - b.t);
      nested.push({ kind: 'tail', t: o.endTime });
      for (const n of nested) {
        const b = ball(n.t);
        n.x = b[0];
        n.y = b[1];
        n.hit = null;
      }
      const headHit = h.result && h.result !== 'miss';
      const headBit = headHit && h.press ? h.press.bit : 0;
      const otherBit = headBit === 1 ? 2 : 1;
      let tracking = false;
      let acceptAny = null;
      let prevKeys = 0;
      let post = false;
      let ni = 0;
      let i0 = Math.max(0, frameAt(o.time - win.meh));
      if (i0 > 0) prevKeys = F.k[i0 - 1] & 3;
      for (let i = i0; i < N && ni < nested.length; i++) {
        const ft = F.t[i];
        const keys = F.k[i] & 3;
        const headJudged = h.judgeT !== null && h.judgeT <= ft;
        if (headJudged && headHit && !post) {
          post = true;
          // late head hit: passed ticks are hit if all of them are within the expanded follow area
          const cx = F.x[i];
          const cy = F.y[i];
          let all = true;
          for (let k = ni; k < nested.length && nested[k].t <= ft && nested[k].kind !== 'tail'; k++) {
            if (hyp(nested[k].x - cx, nested[k].y - cy) > r * FOLLOW_AREA) {
              all = false;
              break;
            }
          }
          while (ni < nested.length && nested[ni].t <= ft && nested[ni].kind !== 'tail') {
            nested[ni].hit = all;
            if (!all) nested[ni].why = 'late-head';
            ni++;
          }
          const b = ball(ft);
          tracking = all || hyp(cx - b[0], cy - b[1]) <= r;
        }
        if (headHit && headJudged && acceptAny === null && !(prevKeys & otherBit)) acceptAny = ft;
        const valid = headHit && headJudged && (acceptAny === null || ft <= acceptAny) ? (keys & headBit) !== 0 : keys !== 0;
        const b = ball(ft);
        const d = hyp(F.x[i] - b[0], F.y[i] - b[1]);
        const inArea = d <= (tracking ? r * FOLLOW_AREA : r);
        tracking = inArea && valid && ft >= o.time - win.meh;
        prevKeys = keys;
        if (!headJudged) continue;
        while (ni < nested.length) {
          const n = nested[ni];
          if (n.kind === 'tail') {
            if (ft - n.t < TAIL_LENIENCY) break;
            if (tracking) n.hit = true;
            else if (ft >= n.t) {
              n.hit = false;
              n.why = keys === 0 ? 'released' : valid ? 'slipped' : 'wrong-key';
              n.dist = d / r;
            } else break;
            ni++;
            continue;
          }
          if (n.t > ft) break;
          n.hit = tracking;
          if (!tracking) {
            n.why = keys === 0 ? 'released' : !valid ? 'wrong-key' : 'slipped';
            n.dist = d / r;
          }
          ni++;
        }
      }
      for (; ni < nested.length; ni++) {
        nested[ni].hit = false;
        nested[ni].why = 'released';
      }
      h.nested = nested;
      for (const n of nested) {
        if (n.kind === 'tail') {
          if (n.hit) tailsHit++;
        } else {
          ticksTotal++;
          if (n.hit) ticksHit++;
        }
      }
    }

    // ---- miss causes + aim geometry
    const pressIdx = (t) => {
      // first press with time >= t
      let lo = 0;
      let hi = presses.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (presses[m].t < t) lo = m + 1;
        else hi = m;
      }
      return lo;
    };
    for (const h of heads) {
      if (h.result !== 'miss' || h.cause) continue;
      // a click near the object's time that did not land on it -> aim
      let best = null;
      for (let j = pressIdx(h.t - win.meh); j < presses.length && presses[j].t <= h.t + win.meh; j++) {
        const p = presses[j];
        if (p.use === 'hit' && p.target === h.i) continue;
        if (!best || Math.abs(p.t - h.t) < Math.abs(best.t - h.t)) best = p;
      }
      if (h.forced) {
        h.cause = 'skipped';
        if (best) h.aimPress = best;
      } else if (best && hyp(best.x - h.x, best.y - h.y) > r) {
        h.cause = 'aim';
        h.aimPress = best;
      } else if (h.notelocks.length) {
        h.cause = 'notelock';
        h.aimPress = h.notelocks[0];
      } else if (h.earlyShakes.length) {
        h.cause = 'early';
      } else {
        let late = null;
        for (let j = pressIdx(h.t + win.meh); j < presses.length && presses[j].t <= h.t + win.meh + 150; j++) {
          const p = presses[j];
          if (hyp(p.x - h.x, p.y - h.y) <= r * 1.1) {
            late = p;
            break;
          }
        }
        if (late) {
          h.cause = 'late';
          h.latePress = late;
        } else {
          const c = cursorAt(h.t);
          h.cause = c && hyp(c.x - h.x, c.y - h.y) <= r * 1.2 ? 'noclick-there' : 'noclick';
        }
      }
    }

    // aim relative to the movement from the previous object
    for (let k = 0; k < heads.length; k++) {
      const h = heads[k];
      const o = proc.objects[h.i];
      const prevObj = h.i > 0 ? proc.objects[h.i - 1] : null;
      h.cat = 'first';
      if (!prevObj || prevObj.kind === 'spinner') continue;
      const ax = prevObj.endX + prevObj.stackOffset;
      const ay = prevObj.endY + prevObj.stackOffset;
      const dx = h.x - ax;
      const dy = h.y - ay;
      const D = hyp(dx, dy);
      const gap = (h.t - prevObj.endTime) / rate; // real ms
      h.jump = { D, gap, ax, ay, prevEnd: prevObj.endTime };
      if (gap > 1500) {
        h.cat = 'pause';
        continue;
      }
      if (D >= 2.5 * r) h.cat = 'jump';
      else if (gap < 140) h.cat = 'stream';
      else h.cat = 'close';
      const p = h.press || h.aimPress;
      if (!p || D < r) continue;
      const ux = dx / D;
      const uy = dy / D;
      const ex = p.x - h.x;
      const ey = p.y - h.y;
      const a = { along: ex * ux + ey * uy, across: ex * -uy + ey * ux, dist: hyp(ex, ey), ux, uy };
      // trajectory: how far past the target did the cursor travel before/around the click
      let maxProj = -Infinity;
      let arrive = null;
      const iEnd = frameAt(p.t + 40);
      for (let i = Math.max(0, frameAt(prevObj.endTime)); i >= 0 && i <= iEnd; i++) {
        const proj = (F.x[i] - ax) * ux + (F.y[i] - ay) * uy;
        if (F.t[i] <= p.t + 40 && proj > maxProj) maxProj = proj;
        if (arrive === null && hyp(F.x[i] - h.x, F.y[i] - h.y) <= r) arrive = F.t[i];
      }
      a.trajOver = isFinite(maxProj) ? maxProj - D : 0;
      a.arriveLead = arrive === null ? null : (p.t - arrive) / rate; // ms the cursor was on the circle before the click
      a.corrected = a.trajOver > 0.6 * r && a.along < a.trajOver - 0.4 * r;
      h.aim = a;
    }

    const report = summarize({ map, rep, proc, mo, win, r, heads, recs, presses, keysUsed, ticks: { hit: ticksHit, total: ticksTotal }, tailsHit, rate });
    // raw data for the replay viewer
    report.proc = proc;
    report.frames = F;
    report.presses = presses.map((p) => ({ t: p.t, x: p.x, y: p.y, bit: p.bit, use: p.use }));
    report.windows = win;
    // every judgement in time order for live stats in the viewer: [time, kind, result]
    // kind 0 = circle/slider head (result 0 great, 1 ok, 2 meh, 3 miss), 1 = slider tick/repeat, 2 = slider end,
    // 3 = spinner (not simulated, counted as great); result for 1/2: 1 hit, 0 missed
    const RES = { great: 0, ok: 1, meh: 2, miss: 3 };
    const events = [];
    for (const h of heads) {
      const jt = h.result !== 'miss' && h.press ? h.press.t : h.t + win.meh;
      events.push([jt, 0, RES[h.result] === undefined ? 3 : RES[h.result]]);
      if (h.nested) for (const n of h.nested) events.push([n.t, n.kind === 'tail' ? 2 : 1, n.hit ? 1 : 0]);
    }
    for (const s of recs) if (s.kind === 'spinner') events.push([proc.objects[s.i].endTime, 3, 0]);
    events.sort((a, b) => a[0] - b[0]);
    report.events = events;
    return report;
  }

  // ------------------------------------------------------------- summary
  function summarize(c) {
    const { heads, r, win, rate } = c;
    const counts = { great: 0, ok: 0, meh: 0, miss: 0 };
    for (const h of heads) counts[h.result]++;
    const spinners = c.recs.length - heads.length;

    // timing (real ms = map ms / rate)
    const hits = heads.filter((h) => h.result && h.result !== 'miss' && h.off !== null);
    const offs = hits.map((h) => h.off / rate);
    const byCat = {};
    for (const cat of ['stream', 'jump', 'close']) {
      const v = hits.filter((h) => h.cat === cat).map((h) => h.off / rate);
      byCat[cat] = { n: v.length, mean: mean(v), ur: sd(v) * 10 };
    }
    const byKey = {};
    for (const bit of [1, 2]) {
      const v = hits.filter((h) => h.press && h.press.bit === bit).map((h) => h.off / rate);
      byKey[bit] = { n: v.length, mean: mean(v), ur: sd(v) * 10 };
    }
    const half = c.proc.firstTime + (c.proc.lastTime - c.proc.firstTime) / 2;
    const firstHalf = hits.filter((h) => h.t < half).map((h) => h.off / rate);
    const secondHalf = hits.filter((h) => h.t >= half).map((h) => h.off / rate);
    const timing = {
      n: offs.length, mean: mean(offs), median: median(offs), ur: sd(offs) * 10, early: offs.filter((v) => v < 0).length, late: offs.filter((v) => v > 0).length,
      byCat, byKey, halves: [{ mean: mean(firstHalf), ur: sd(firstHalf) * 10 }, { mean: mean(secondHalf), ur: sd(secondHalf) * 10 }],
      windows: { great: win.great / rate, ok: win.ok / rate, meh: win.meh / rate },
    };

    // aim on jumps
    const jumps = heads.filter((h) => h.cat === 'jump' && h.aim);
    const alongN = jumps.map((h) => h.aim.along / r);
    const over = jumps.filter((h) => h.aim.along > 0.35 * r);
    const under = jumps.filter((h) => h.aim.along < -0.35 * r);
    const corrected = jumps.filter((h) => h.aim.corrected);
    const bins = [
      { label: 'short', lo: 0, hi: 150 },
      { label: 'medium', lo: 150, hi: 250 },
      { label: 'long', lo: 250, hi: 1e9 },
    ].map((b) => {
      const v = jumps.filter((h) => h.jump.D >= b.lo && h.jump.D < b.hi);
      const al = v.map((h) => h.aim.along);
      return { label: b.label, lo: b.lo, hi: b.hi, n: v.length, along: mean(al), sd: sd(al), over: v.filter((h) => h.aim.along > 0.35 * r).length, under: v.filter((h) => h.aim.along < -0.35 * r).length };
    });
    const horiz = jumps.filter((h) => Math.abs(h.aim.ux) >= Math.abs(h.aim.uy));
    const vert = jumps.filter((h) => Math.abs(h.aim.ux) < Math.abs(h.aim.uy));
    const aim = {
      n: jumps.length, meanAlong: mean(jumps.map((h) => h.aim.along)), meanAcross: mean(jumps.map((h) => h.aim.across)),
      sdAlong: sd(jumps.map((h) => h.aim.along)), sdAcross: sd(jumps.map((h) => h.aim.across)),
      over: over.length, under: under.length, corrected: corrected.length, medianAlongN: median(alongN), bins,
      horiz: { n: horiz.length, along: mean(horiz.map((h) => h.aim.along)), over: horiz.filter((h) => h.aim.along > 0.35 * r).length },
      vert: { n: vert.length, along: mean(vert.map((h) => h.aim.along)), over: vert.filter((h) => h.aim.along > 0.35 * r).length },
      trajOver: mean(jumps.map((h) => Math.max(0, h.aim.trajOver))),
    };

    // misses
    const misses = heads.filter((h) => h.result === 'miss');
    const causes = {};
    for (const h of misses) causes[h.cause] = (causes[h.cause] || 0) + 1;
    const aimMisses = misses.filter((h) => (h.cause === 'aim' || h.cause === 'skipped') && h.aim);
    const aimMissDir = { over: 0, under: 0, side: 0 };
    for (const h of aimMisses) {
      const a = h.aim;
      if (Math.abs(a.across) > Math.abs(a.along)) aimMissDir.side++;
      else if (a.along > 0) aimMissDir.over++;
      else aimMissDir.under++;
    }

    // sliders
    const sliderEvents = [];
    for (const h of heads) {
      if (!h.nested) continue;
      for (const n of h.nested) if (n.hit === false) sliderEvents.push({ obj: h.i, t: n.t, kind: n.kind, why: n.why, dist: n.dist, x: n.x, y: n.y });
    }
    const breaks = sliderEvents.filter((e) => e.kind !== 'tail');
    const tailMiss = sliderEvents.filter((e) => e.kind === 'tail');
    const sliders = {
      count: heads.filter((h) => h.kind === 'slider').length, ticks: c.ticks, tailsHit: c.tailsHit,
      breaks: breaks.length, released: breaks.filter((e) => e.why === 'released').length, slipped: breaks.filter((e) => e.why === 'slipped').length,
      wrongKey: breaks.filter((e) => e.why === 'wrong-key').length, tailMiss: tailMiss.length, tailReleased: tailMiss.filter((e) => e.why === 'released').length,
    };

    // problem sections (~4 bars)
    const tp = (c.map.timingPoints || []).find((t) => t.uninherited && t.beatLength > 0);
    const beat = tp ? tp.beatLength : 500;
    const secLen = Math.max(4000, Math.min(20000, beat * 16));
    const secs = new Map();
    const add = (t, pts, kind) => {
      const k = Math.floor((t - c.proc.firstTime) / secLen);
      if (!secs.has(k)) secs.set(k, { k, start: c.proc.firstTime + k * secLen, pts: 0, miss: 0, meh: 0, ok: 0, breaks: 0 });
      const s = secs.get(k);
      s.pts += pts;
      s[kind]++;
    };
    for (const h of heads) {
      if (h.result === 'miss') add(h.t, 3, 'miss');
      else if (h.result === 'meh') add(h.t, 1.5, 'meh');
      else if (h.result === 'ok') add(h.t, 0.7, 'ok');
    }
    for (const e of breaks) add(e.t, 2, 'breaks');
    const sections = [...secs.values()]
      .filter((s) => s.pts >= 2)
      .sort((a, b) => b.pts - a.pts)
      .slice(0, 5)
      .map((s) => Object.assign(s, { end: s.start + secLen, label: fmtTime(s.start / rate) + '–' + fmtTime((s.start + secLen) / rate) }));

    // compare with lazer's own statistics (validates the simulation)
    let check = null;
    const ls = c.rep.lazer && c.rep.lazer.statistics;
    if (ls) {
      check = {
        lazer: { great: ls.great || 0, ok: ls.ok || 0, meh: ls.meh || 0, miss: ls.miss || 0, tickHit: ls.large_tick_hit || 0, tickMiss: ls.large_tick_miss || 0, tailHit: ls.slider_tail_hit || 0 },
        sim: { great: counts.great, ok: counts.ok, meh: counts.meh, miss: counts.miss, tickHit: c.ticks.hit, tickMiss: c.ticks.total - c.ticks.hit, tailHit: c.tailsHit },
        spinners,
      };
      const L = check.lazer;
      const S = check.sim;
      const diff = Math.abs(L.great - S.great) + Math.abs(L.ok - S.ok) + Math.abs(L.meh - S.meh) + Math.abs(L.miss - S.miss);
      check.agreement = 1 - Math.max(0, diff - spinners) / Math.max(1, heads.length);
    } else {
      check = { lazer: { great: c.rep.n300, ok: c.rep.n100, meh: c.rep.n50, miss: c.rep.nMiss }, sim: counts, spinners };
    }

    const report = {
      meta: {
        title: c.map.title, artist: c.map.artist, diff: c.map.diffName, creator: c.map.creator, mods: c.mo.names, rate, od: c.mo.od,
        cs: c.proc.cs, ar: c.proc.ar, radius: r, player: c.rep.player, date: c.rep.timestamp, combo: c.rep.maxCombo,
        acc: lazerAccuracy(c.rep.lazer) || accuracy(check.lazer), objects: c.recs.length, duration: (c.proc.lastTime - c.proc.firstTime) / rate, keysUsed: c.keysUsed,
      },
      counts, timing, aim, misses: { n: misses.length, causes, aimDir: aimMissDir }, sliders, sections, check,
      objects: c.heads.map((h) => ({
        i: h.i, kind: h.kind, t: h.t, x: h.x, y: h.y, res: h.result, off: h.off === null ? null : h.off / rate, cause: h.cause, cat: h.cat,
        key: h.press ? h.press.bit : 0,
        press: h.press ? { t: h.press.t, x: h.press.x, y: h.press.y } : h.aimPress ? { t: h.aimPress.t, x: h.aimPress.x, y: h.aimPress.y, miss: true } : null,
        aim: h.aim ? { along: h.aim.along, across: h.aim.across, trajOver: h.aim.trajOver, corrected: h.aim.corrected, lead: h.aim.arriveLead } : null,
        D: h.jump ? h.jump.D : null,
        nested: h.nested ? h.nested.filter((n) => n.hit === false).map((n) => ({ t: n.t, kind: n.kind, why: n.why, x: n.x, y: n.y })) : null,
      })),
      sliderEvents,
    };
    report.tips = tips(report);
    return report;
  }

  // accuracy as osu!lazer shows it: base scores incl. slider ticks (30) and slider ends (150)
  function lazerAccuracy(lz) {
    const st = lz && lz.statistics;
    const mx = lz && lz.maximum_statistics;
    if (!st || !mx) return 0;
    const B = { great: 300, ok: 100, meh: 50, large_tick_hit: 30, small_tick_hit: 10, slider_tail_hit: 150 };
    let got = 0;
    let max = 0;
    for (const k in B) {
      got += B[k] * (st[k] || 0);
      max += B[k] * (mx[k] || 0);
    }
    return max ? got / max : 0;
  }

  function accuracy(s) {
    const n = s.great + s.ok + s.meh + s.miss;
    return n ? (300 * s.great + 100 * s.ok + 50 * s.meh) / (300 * n) : 0;
  }

  // ---------------------------------------------------------------- tips
  // Coaching tips, most important first. Each tip carries example times for the replay viewer.
  function tips(rep) {
    const out = [];
    const r = rep.meta.radius;
    const objs = rep.objects;
    const ex = (f, n) => objs.filter(f).slice(0, n || 12).map((o) => o.t);
    const px = (v) => Math.round(v) + ' px';
    const A = rep.aim;

    const relax = rep.meta.mods.includes('RX');
    const autopilot = rep.meta.mods.includes('AP');

    // overflick / underaim on jumps: only when the bias is clear (not just normal scatter)
    if (A.n >= 6 && !autopilot) {
      const overPct = A.over / A.n;
      const underPct = A.under / A.n;
      const tStat = A.sdAlong > 0 ? A.meanAlong / (A.sdAlong / Math.sqrt(A.n)) : 0;
      const overall = Math.abs(A.meanAlong) >= 0.12 * r && Math.abs(tStat) >= 2.5;
      // or only on one jump length (e.g. long jumps)
      const binHit = overall ? null : A.bins.find((b) => b.n >= 10 && b.sd > 0 && Math.abs(b.along) >= 0.15 * r && Math.abs(b.along / (b.sd / Math.sqrt(b.n))) >= 2.5);
      if (binHit) {
        const o = binHit.along > 0;
        out.push({
          id: o ? 'overflick' : 'underaim', sev: (o ? binHit.over : binHit.under) * 1.2 + 1, icon: o ? '↗' : '↙',
          title: o ? 'Overflicking ' + binHit.label + ' jumps' : 'Undershooting ' + binHit.label + ' jumps',
          text: 'On ' + binHit.label + ' jumps (' + (binHit.hi < 1e8 ? binHit.lo + '–' + binHit.hi : '≥' + binHit.lo) + ' px, n=' + binHit.n + ') you land ' + px(Math.abs(binHit.along)) +
            (o ? ' past the centre on average. Brake earlier on this distance.' : ' short of the centre on average. Aim through the circle on this distance.'),
          examples: ex((q) => q.cat === 'jump' && q.aim && q.D >= binHit.lo && q.D < binHit.hi && (o ? q.aim.along > 0.35 * r : q.aim.along < -0.35 * r)),
        });
      }
      if (overall && A.meanAlong > 0) {
        const worst = A.bins.filter((b) => b.n >= 3).sort((a, b) => b.over / b.n - a.over / a.n)[0];
        let where = '';
        if (worst && worst.over / worst.n > overPct + 0.1) where = ' Worst on ' + worst.label + ' jumps (' + Math.round((100 * worst.over) / worst.n) + ' %).';
        if (A.horiz.n >= 4 && A.vert.n >= 4) {
          const h = A.horiz.over / A.horiz.n;
          const v = A.vert.over / A.vert.n;
          if (h > v + 0.15) where += ' Mostly on horizontal jumps.';
          else if (v > h + 0.15) where += ' Mostly on vertical jumps.';
        }
        out.push({
          id: 'overflick', sev: overPct * A.n * 1.2, icon: '↗', title: 'You overflick',
          text: Math.round(overPct * 100) + ' % of your jumps land past the circle centre (avg ' + px(A.meanAlong) + ' too far).' + where +
            ' Aim for the centre and brake earlier; if it happens everywhere, lower your sensitivity a bit.',
          examples: ex((o) => o.cat === 'jump' && o.aim && o.aim.along > 0.35 * r),
        });
      } else if (overall && A.meanAlong < 0) {
        out.push({
          id: 'underaim', sev: underPct * A.n * 1.2, icon: '↙', title: 'You aim too short',
          text: Math.round(underPct * 100) + ' % of your jumps land before the circle centre (avg ' + px(-A.meanAlong) + ' short). ' +
            'Aim through the circle, not just to its edge; maybe raise your sensitivity a bit.',
          examples: ex((o) => o.cat === 'jump' && o.aim && o.aim.along < -0.35 * r),
        });
      }
      if (A.corrected / A.n >= 0.15) {
        out.push({
          id: 'corrected', sev: (A.corrected / A.n) * A.n * 0.8, icon: '↩', title: 'Past the target and back',
          text: 'On ' + A.corrected + ' of ' + A.n + ' jumps the cursor first flies past the circle (avg ' + px(A.trajOver) + ') and then corrects back. ' +
            'That costs time and accuracy – flick calmer and more deliberately.',
          examples: ex((o) => o.aim && o.aim.corrected),
        });
      }
    }

    // aim misses
    const M = rep.misses;
    const aimM = (M.causes.aim || 0) + (M.causes.skipped || 0);
    if (aimM > 0) {
      const d = M.aimDir;
      const dir = d.over > d.under && d.over >= d.side ? ' – mostly too far (overflick)' : d.under > d.over && d.under >= d.side ? ' – mostly too short' : d.side > 0 ? ' – often off to the side' : '';
      out.push({
        id: 'aimmiss', sev: aimM * 3, icon: '◎', title: aimM + '× clicked next to the circle',
        text: 'You clicked, but not on the circle' + dir + '.' + (M.causes.skipped ? ' ' + M.causes.skipped + '× you already hit the next circle (skipped a note).' : ''),
        examples: ex((o) => o.res === 'miss' && (o.cause === 'aim' || o.cause === 'skipped')),
      });
    }
    const noClick = (M.causes.noclick || 0) + (M.causes['noclick-there'] || 0);
    if (noClick > 0) {
      out.push({
        id: 'noclick', sev: noClick * 2.5, icon: '✋', title: noClick + '× not clicked',
        text: (M.causes['noclick-there'] ? M.causes['noclick-there'] + '× the cursor was even on the circle but no click came – lost the rhythm or under-tapped. ' : '') +
          'Watch your tapping on streams/triples (alternate, count the rhythm).',
        examples: ex((o) => o.res === 'miss' && (o.cause === 'noclick' || o.cause === 'noclick-there')),
      });
    }
    const early = (M.causes.early || 0) + (M.causes.notelock || 0);
    if (early > 0) {
      out.push({
        id: 'earlymiss', sev: early * 2.5, icon: '⏪', title: early + '× clicked way too early',
        text: 'The click came well before the circle' + (M.causes.notelock ? ' (' + M.causes.notelock + '× notelock: the previous circle was still active)' : '') + '. Let the approach circle close completely.',
        examples: ex((o) => o.res === 'miss' && (o.cause === 'early' || o.cause === 'notelock')),
      });
    }
    if (M.causes.late) {
      out.push({
        id: 'latemiss', sev: M.causes.late * 2.5, icon: '⏩', title: M.causes.late + '× clicked too late',
        text: 'The cursor was there, but the click came after the hit window.',
        examples: ex((o) => o.res === 'miss' && o.cause === 'late'),
      });
    }

    // timing bias (meaningless with Relax: the game clicks for you)
    const T = rep.timing;
    if (T.n >= 20 && !relax) {
      if (Math.abs(T.mean) >= 4) {
        const late = T.mean > 0;
        out.push({
          id: 'bias', sev: Math.min(12, Math.abs(T.mean) / 2) + T.n * 0.01, icon: late ? '🐢' : '🐇', title: 'On average ' + Math.abs(round(T.mean, 1)) + ' ms too ' + (late ? 'late' : 'early'),
          text: Math.round((100 * (late ? T.late : T.early)) / T.n) + ' % of your clicks are ' + (late ? 'late' : 'early') + '. ' +
            (Math.abs(T.mean) >= 10 ? 'If it is like this on every map: adjust the audio offset in osu! by about ' + (late ? '+' : '') + Math.round(T.mean) + ' ms. ' : '') +
            'Listen to the beat instead of only watching the approach circle.',
          examples: [],
        });
      }
      const s = T.byCat.stream;
      const j = T.byCat.jump;
      if (s.n >= 10 && j.n >= 10 && Math.abs(s.mean - j.mean) >= 7) {
        const jumpWorse = Math.abs(j.mean) > Math.abs(s.mean);
        const w = jumpWorse ? j : s;
        const early = w.mean < 0;
        const sign = (v) => (v > 0 ? '+' : '') + round(v, 1);
        out.push({
          id: 'catbias', sev: Math.abs(s.mean - j.mean) / 2, icon: '⏱', title: (jumpWorse ? 'On jumps' : 'On streams') + ' you click too ' + (early ? 'early' : 'late'),
          text: 'Jumps avg ' + sign(j.mean) + ' ms, streams avg ' + sign(s.mean) + ' ms. ' +
            (jumpWorse
              ? early ? 'You click while still moving – arrive first, then click.' : 'The jump takes too long – start moving earlier (read the approach circle).'
              : early ? 'You rush streams – keep the tempo.' : 'You fall behind on streams – relax your fingers, control the tempo.'),
          examples: objs.filter((o) => o.cat === (jumpWorse ? 'jump' : 'stream') && o.off !== null && (early ? o.off < -rep.timing.windows.great : o.off > rep.timing.windows.great)).slice(0, 12).map((o) => o.t),
        });
      }
      const k1 = T.byKey[1];
      const k2 = T.byKey[2];
      if (k1.n >= 15 && k2.n >= 15 && Math.abs(k1.mean - k2.mean) >= 7) {
        const slow = k1.mean > k2.mean ? 'left' : 'right';
        out.push({
          id: 'keybias', sev: Math.abs(k1.mean - k2.mean) / 2, icon: '⌨', title: 'Your ' + slow + ' key is slower',
          text: 'Left avg ' + round(k1.mean, 1) + ' ms, right avg ' + round(k2.mean, 1) + ' ms. Your ' + slow + ' finger comes later – practise alternating.',
          examples: [],
        });
      }
      if (T.halves[1].ur > T.halves[0].ur * 1.25 && T.halves[1].ur - T.halves[0].ur > 20) {
        out.push({
          id: 'stamina', sev: 3, icon: '🔋', title: 'Second half less accurate',
          text: 'UR first half ' + Math.round(T.halves[0].ur) + ', second half ' + Math.round(T.halves[1].ur) + ' – stamina or focus drops.',
          examples: [],
        });
      }
    }

    // sliders
    const S = rep.sliders;
    if (S.breaks > 0) {
      const parts = [];
      if (S.released) parts.push(S.released + '× released the key too early');
      if (S.slipped) parts.push(S.slipped + '× slipped out of the slider ball');
      if (S.wrongKey) parts.push(S.wrongKey + '× held with the wrong key');
      out.push({
        id: 'sliderbreak', sev: S.breaks * 2, icon: '〰', title: S.breaks + '× slider break',
        text: parts.join(', ') + '. Hold sliders to the end and follow the ball.',
        examples: rep.sliderEvents.filter((e) => e.kind !== 'tail').slice(0, 12).map((e) => e.t),
      });
    }
    if (S.tailMiss >= 3) {
      out.push({
        id: 'sliderend', sev: S.tailMiss * 0.5, icon: '⤓', title: S.tailMiss + '× missed slider end',
        text: 'Costs no combo, but accuracy/score. Mostly released too early (' + S.tailReleased + '×).',
        examples: rep.sliderEvents.filter((e) => e.kind === 'tail').slice(0, 12).map((e) => e.t),
      });
    }

    // sections to practise
    if (rep.sections.length) {
      out.push({
        id: 'sections', sev: 1, icon: '📍', title: 'Practise these parts',
        text: rep.sections.slice(0, 3).map((s) => s.label + ' (' + [s.miss && s.miss + ' miss', s.breaks && s.breaks + ' slider break', s.meh && s.meh + '× 50', s.ok && s.ok + '× 100'].filter(Boolean).join(', ') + ')').join(' · '),
        examples: rep.sections.slice(0, 3).map((s) => s.start),
      });
    }

    if (relax) out.push({ id: 'relax', sev: 0, icon: 'ℹ', title: 'Relax mod', text: 'With Relax the game clicks for you – timing tips are hidden.', examples: [] });
    if (autopilot) out.push({ id: 'autopilot', sev: 0, icon: 'ℹ', title: 'Autopilot mod', text: 'With Autopilot the game aims for you – aim tips are hidden.', examples: [] });
    out.sort((a, b) => b.sev - a.sev);
    return out;
  }

  // live stats at map time t (lazer rules): judgement counts, combo, max combo and accuracy.
  // Accuracy uses lazer's base scores: great 300, ok 100, meh 50, slider tick/repeat 30, slider end 150.
  function liveStats(rep, t) {
    const ev = rep.events || [];
    if (!rep._cum) {
      const cum = [];
      const c = { great: 0, ok: 0, meh: 0, miss: 0, tickHit: 0, tickMiss: 0, tailHit: 0, tailMiss: 0, combo: 0, maxCombo: 0, got: 0, max: 0 };
      const BASE = [300, 100, 50, 0];
      const NAME = ['great', 'ok', 'meh', 'miss'];
      for (const e of ev) {
        if (e[1] === 0 || e[1] === 3) {
          const r = e[1] === 3 ? 0 : e[2];
          c[NAME[r]]++;
          c.got += BASE[r];
          c.max += 300;
          c.combo = r === 3 ? 0 : c.combo + 1;
        } else if (e[1] === 1) {
          c.max += 30;
          if (e[2]) {
            c.tickHit++;
            c.got += 30;
            c.combo++;
          } else {
            c.tickMiss++;
            c.combo = 0;
          }
        } else {
          c.max += 150;
          if (e[2]) {
            c.tailHit++;
            c.got += 150;
            c.combo++;
          } else c.tailMiss++; // a missed slider end costs accuracy but no combo
        }
        if (c.combo > c.maxCombo) c.maxCombo = c.combo;
        cum.push(Object.assign({ t: e[0] }, c));
      }
      rep._cum = cum;
    }
    const cum = rep._cum;
    let lo = 0;
    let hi = cum.length - 1;
    if (!cum.length || cum[0].t > t) return { great: 0, ok: 0, meh: 0, miss: 0, tickHit: 0, tickMiss: 0, tailHit: 0, tailMiss: 0, combo: 0, maxCombo: 0, acc: 1, judged: 0, total: cum.length };
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (cum[m].t <= t) lo = m;
      else hi = m - 1;
    }
    const s = cum[lo];
    return Object.assign({}, s, { acc: s.max ? s.got / s.max : 1, judged: lo + 1, total: cum.length });
  }

  exports.analyze = analyze;
  exports.lazerAccuracy = lazerAccuracy;
  exports.liveStats = liveStats;
  exports.hitWindows = hitWindows;
  exports.modOptions = modOptions;
  exports.fmtTime = fmtTime;
})(
  typeof module !== 'undefined' && module.exports ? module.exports : (window.OsuAnalysis = {}),
  typeof module !== 'undefined' && module.exports ? require('./parser.js') : window.OsuParser
);

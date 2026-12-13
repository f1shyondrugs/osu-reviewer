// Small canvas charts with draw-in animation, hover tooltips and click-through.
(function (C) {
  'use strict';
  const U = window.UI;
  let tip = null;
  const live = new Set();

  function setup(cv) {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth || 300;
    const h = cv.clientHeight || 150;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
  }
  // one shared tooltip; "rich" tooltips (with a banner) get their own frame without padding
  function showTip(html, x, y) {
    if (!tip) {
      tip = document.querySelector('.tooltip') || document.createElement('div');
      if (!tip.isConnected) document.body.appendChild(tip);
    }
    if (tip._html !== html) {
      tip.innerHTML = html;
      tip._html = html;
    }
    tip.className = 'tooltip' + (html.indexOf('tt-banner') >= 0 || html.indexOf('tt-rich') >= 0 ? ' rich' : '');
    tip.style.opacity = '1';
    const r = tip.getBoundingClientRect();
    let left = x + 16;
    if (left + r.width > window.innerWidth - 10) left = x - r.width - 16;
    let top = y - r.height - 14;
    if (top < 8) top = y + 18;
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.min(window.innerHeight - r.height - 8, top) + 'px';
  }
  function hideTip() {
    if (tip) tip.style.opacity = '0';
  }
  C.showTip = showTip;
  C.hideTip = hideTip;
  // hover tooltips for any element: C.bindTip(el, () => html)
  C.bindTip = (el, make) => {
    el.addEventListener('mouseenter', (e) => showTip(make(), e.clientX, e.clientY));
    el.addEventListener('mousemove', (e) => showTip(make(), e.clientX, e.clientY));
    el.addEventListener('mouseleave', hideTip);
  };
  function rolling(vals, k) {
    const out = [];
    for (let i = 0; i < vals.length; i++) {
      let s = 0;
      let n = 0;
      for (let j = Math.max(0, i - k + 1); j <= i; j++) {
        s += vals[j];
        n++;
      }
      out.push(s / n);
    }
    return out;
  }

  // points: [{ y, label, id }] in chronological order
  C.line = (cv, cfg) => {
    cv._cfg = cfg;
    cv._hover = -1;
    live.add(cv);
    const start = performance.now();
    const animate = !U.reduced() && cfg.animate !== false;
    const frame = (now) => {
      const k = animate ? Math.min(1, (now - start) / 900) : 1;
      draw(cv, k);
      if (k < 1 && cv.isConnected) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    if (!cv._bound) {
      cv._bound = true;
      cv.addEventListener('mousemove', (e) => {
        const c = cv._cfg;
        if (!c || !c.points.length || !cv._geo) return;
        const b = cv.getBoundingClientRect();
        const x = e.clientX - b.left;
        let best = -1;
        let bd = 1e9;
        cv._geo.xs.forEach((px, i) => {
          const d = Math.abs(px - x);
          if (d < bd) {
            bd = d;
            best = i;
          }
        });
        if (best !== cv._hover) {
          cv._hover = best;
          draw(cv, 1);
        }
        const p = c.points[best];
        const val = c.fmt ? c.fmt(p.y) : String(p.y);
        if (p) showTip(c.tooltip ? c.tooltip(p, val) : U.esc(p.label || '') + '<div class="mut">' + U.esc(val) + '</div>', e.clientX, e.clientY);
      });
      cv.addEventListener('mouseleave', () => {
        cv._hover = -1;
        hideTip();
        draw(cv, 1);
      });
      cv.addEventListener('click', () => {
        const c = cv._cfg;
        if (c && c.onClick && cv._hover >= 0) {
          hideTip();
          c.onClick(c.points[cv._hover]);
        }
      });
    }
  };

  function draw(cv, k) {
    const c = cv._cfg;
    const { g, w, h } = setup(cv);
    g.clearRect(0, 0, w, h);
    const pts = c.points;
    const padL = 42;
    const padR = 10;
    const padT = 10;
    const padB = 20;
    if (!pts.length) {
      g.fillStyle = '#8a7f86';
      g.font = '13px Segoe UI';
      g.textAlign = 'center';
      g.fillText('No data yet', w / 2, h / 2);
      return;
    }
    const ys = pts.map((p) => p.y);
    let lo = c.yMin != null ? c.yMin : Math.min(...ys);
    let hi = c.yMax != null ? c.yMax : Math.max(...ys);
    if (c.robust && ys.length >= 10) {
      // ignore single outliers for the scale (they are drawn at the edge)
      const sorted = ys.slice().sort((a, b) => a - b);
      const q = (f) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(f * (sorted.length - 1))))];
      const iqr = q(0.75) - q(0.25);
      lo = Math.max(lo, q(0.25) - 2.5 * iqr);
      hi = Math.min(hi, q(0.75) + 2.5 * iqr);
    }
    if (c.zero) {
      const m = Math.max(Math.abs(lo), Math.abs(hi), c.minSpan || 1);
      lo = -m;
      hi = m;
    }
    if (hi - lo < (c.minSpan || 1e-6)) {
      const mid = (hi + lo) / 2;
      lo = mid - (c.minSpan || 1) / 2;
      hi = mid + (c.minSpan || 1) / 2;
    }
    const pad = (hi - lo) * 0.08;
    lo -= pad;
    hi += pad;
    const X = (i) => (pts.length === 1 ? (padL + w - padR) / 2 : padL + (i / (pts.length - 1)) * (w - padL - padR));
    const Y = (v) => padT + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * (h - padT - padB);
    cv._geo = { xs: pts.map((_, i) => X(i)) };

    // grid + labels
    g.font = '11px Segoe UI';
    g.fillStyle = '#7d727a';
    g.strokeStyle = 'rgba(255,255,255,0.06)';
    g.lineWidth = 1;
    g.textAlign = 'right';
    for (let i = 0; i <= 3; i++) {
      const v = lo + ((hi - lo) * i) / 3;
      const y = Y(v);
      g.beginPath();
      g.moveTo(padL, y);
      g.lineTo(w - padR, y);
      g.stroke();
      g.fillText(c.axis ? c.axis(v) : v.toFixed(0), padL - 6, y + 4);
    }
    if (c.zero || (lo < 0 && hi > 0)) {
      g.strokeStyle = 'rgba(255,255,255,0.22)';
      g.setLineDash([4, 4]);
      g.beginPath();
      g.moveTo(padL, Y(0));
      g.lineTo(w - padR, Y(0));
      g.stroke();
      g.setLineDash([]);
    }
    if (c.labels) {
      g.textAlign = 'left';
      g.fillStyle = '#7d727a';
      g.fillText(c.labels[0], padL + 4, padT + 11);
      g.fillText(c.labels[1], padL + 4, h - padB - 5);
    }
    // x labels: first / last date
    g.textAlign = 'left';
    if (pts[0].date) g.fillText(new Date(pts[0].date).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit' }), padL, h - 4);
    g.textAlign = 'right';
    if (pts.length > 1 && pts[pts.length - 1].date) g.fillText(new Date(pts[pts.length - 1].date).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit' }), w - padR, h - 4);

    const reveal = padL + (w - padL - padR) * U.easeInOutCubic(k);
    g.save();
    g.beginPath();
    g.rect(0, 0, reveal + 6, h);
    g.clip();
    const col = c.color || '#ff66ab';
    // raw line
    g.strokeStyle = 'rgba(255,255,255,0.16)';
    g.lineWidth = 1.2;
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(X(i), Y(p.y)) : g.moveTo(X(i), Y(p.y))));
    g.stroke();
    // rolling average + area
    const sm = rolling(ys, c.smooth || 5);
    const grad = g.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, col + '55');
    grad.addColorStop(1, col + '00');
    g.beginPath();
    sm.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
    g.lineTo(X(sm.length - 1), h - padB);
    g.lineTo(X(0), h - padB);
    g.closePath();
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 2.6;
    g.lineJoin = 'round';
    g.beginPath();
    sm.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
    g.stroke();
    g.restore();
    // points pop in as the line passes them
    pts.forEach((p, i) => {
      const x = X(i);
      const pk = Math.max(0, Math.min(1, (reveal - x + 30) / 60));
      if (pk <= 0) return;
      const r = (cv._hover === i ? 5.5 : 3) * U.easeOutBack(pk);
      g.fillStyle = p.color || (cv._hover === i ? '#fff' : col);
      g.beginPath();
      g.arc(x, Y(p.y), Math.max(0, r), 0, Math.PI * 2);
      g.fill();
    });
    if (cv._hover >= 0) {
      g.strokeStyle = 'rgba(255,255,255,0.25)';
      g.beginPath();
      g.moveTo(X(cv._hover), padT);
      g.lineTo(X(cv._hover), h - padB);
      g.stroke();
    }
  }

  C.spark = (cv, vals, color) => {
    cv._spark = { vals, color };
    live.add(cv);
    const start = performance.now();
    const frame = (now) => {
      const k = U.reduced() ? 1 : Math.min(1, (now - start) / 800);
      drawSpark(cv, k);
      if (k < 1 && cv.isConnected) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  function drawSpark(cv, k) {
    const { vals, color } = cv._spark;
    const { g, w, h } = setup(cv);
    g.clearRect(0, 0, w, h);
    if (vals.length < 2) return;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const X = (i) => 2 + (i / (vals.length - 1)) * (w - 4);
    const Y = (v) => (hi === lo ? h / 2 : 3 + (1 - (v - lo) / (hi - lo)) * (h - 6));
    g.save();
    g.beginPath();
    g.rect(0, 0, w * U.easeInOutCubic(k), h);
    g.clip();
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, (color || '#ff66ab') + '44');
    grad.addColorStop(1, (color || '#ff66ab') + '00');
    g.beginPath();
    vals.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
    g.lineTo(X(vals.length - 1), h);
    g.lineTo(X(0), h);
    g.fillStyle = grad;
    g.fill();
    g.strokeStyle = color || '#ff66ab';
    g.lineWidth = 1.8;
    g.beginPath();
    vals.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
    g.stroke();
    g.restore();
  }

  C.redrawAll = () => {
    for (const cv of live) {
      if (!cv.isConnected) {
        live.delete(cv);
        continue;
      }
      if (cv._cfg) draw(cv, 1);
      else if (cv._spark) drawSpark(cv, 1);
    }
  };
  window.addEventListener('resize', () => C.redrawAll());
})((window.Charts = {}));

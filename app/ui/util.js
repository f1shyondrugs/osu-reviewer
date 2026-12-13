// Shared UI helpers: osu! colours, badges, covers, formatting, small animations.
(function (U) {
  'use strict';
  const I = window.Icons;

  U.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  U.icon = (n, c) => I.icon(n, c);
  // replace <span data-ic="name"> placeholders with SVG icons
  U.hydrate = (root) => {
    for (const el of (root || document).querySelectorAll('[data-ic]')) {
      if (el.dataset.done) continue;
      el.dataset.done = '1';
      if (el.tagName === 'SPAN' && !el.children.length && !el.textContent) el.outerHTML = I.icon(el.dataset.ic);
      else el.insertAdjacentHTML('afterbegin', I.icon(el.dataset.ic));
    }
  };

  // ---- osu!web star rating colour spectrum
  const SR_DOMAIN = [0.1, 1.25, 2, 2.5, 3.3, 4.2, 4.9, 5.8, 6.7, 7.7, 9];
  const SR_RANGE = ['#4290FB', '#4FC0FF', '#4FFFD5', '#7CFF4F', '#F6F05C', '#FF8068', '#FF4E6F', '#C645B8', '#6563DE', '#18158E', '#000000'];
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  U.starColour = (sr) => {
    if (!(sr > 0)) return '#aaaaaa';
    if (sr <= SR_DOMAIN[0]) return SR_RANGE[0];
    if (sr >= SR_DOMAIN[SR_DOMAIN.length - 1]) return SR_RANGE[SR_RANGE.length - 1];
    let i = 0;
    while (sr > SR_DOMAIN[i + 1]) i++;
    const f = (sr - SR_DOMAIN[i]) / (SR_DOMAIN[i + 1] - SR_DOMAIN[i]);
    const a = hex(SR_RANGE[i]);
    const b = hex(SR_RANGE[i + 1]);
    const g = 2.2; // gamma interpolation like d3.interpolateRgb.gamma(2.2)
    const c = a.map((v, k) => Math.round(255 * Math.pow(Math.pow(v / 255, g) + f * (Math.pow(b[k] / 255, g) - Math.pow(v / 255, g)), 1 / g)));
    return 'rgb(' + c.join(',') + ')';
  };
  U.starBadge = (sr) => {
    if (!(sr > 0)) return '<span class="stars" style="background:var(--bg3);color:var(--mut)">' + I.icon('star') + '?</span>';
    const txt = sr >= 6.5 ? '#ffd966' : 'rgba(0,0,0,.78)';
    return '<span class="stars" style="background:' + U.starColour(sr) + ';color:' + txt + '">' + I.icon('star') + sr.toFixed(2) + '</span>';
  };

  // ---- grades + mods
  U.gradeOf = (s) => {
    if (s.rank) return s.rank;
    const n = s.n300 + s.n100 + s.n50 + s.miss;
    if (!n) return 'D';
    const p300 = s.n300 / n;
    const p50 = s.n50 / n;
    const hd = (s.mods || []).some((m) => m === 'HD' || m === 'FL');
    if (p300 === 1) return hd ? 'XH' : 'X';
    if (p300 > 0.9 && p50 < 0.01 && !s.miss) return hd ? 'SH' : 'S';
    if ((p300 > 0.8 && !s.miss) || p300 > 0.9) return 'A';
    if ((p300 > 0.7 && !s.miss) || p300 > 0.8) return 'B';
    if (p300 > 0.6) return 'C';
    return 'D';
  };
  const GRADE_TXT = { XH: 'SS', X: 'SS', SH: 'S', S: 'S', A: 'A', B: 'B', C: 'C', D: 'D', F: 'F' };
  U.grade = (g, pop) => '<span class="grade g-' + U.esc(g) + (pop ? ' pop' : '') + '">' + (GRADE_TXT[g] || U.esc(g)) + '</span>';
  const MOD_T = {
    red: ['HR', 'SD', 'PF', 'DT', 'NC', 'HD', 'FL', 'BL', 'ST', 'AC', 'FI'],
    green: ['EZ', 'NF', 'HT', 'DC'],
    purple: ['TP', 'DA', 'CL', 'RD', 'MR', 'AL', 'SG'],
    blue: ['AT', 'CN', 'RX', 'AP', 'SO'],
  };
  U.mods = (list) => {
    const ms = (list || []).filter((m) => m && m !== 'NM');
    if (!ms.length) return '';
    return '<span class="mods">' + ms.map((m) => {
      const t = Object.keys(MOD_T).find((k) => MOD_T[k].includes(m)) || 'pinkm';
      return '<span class="mod ' + t + '">' + U.esc(m) + '</span>';
    }).join('') + '</span>';
  };

  // ---- covers: online cover -> local background -> generated pattern
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  U.genCover = (seed) => {
    const h = hash(String(seed));
    const hue = h % 360;
    let tri = '';
    for (let i = 0; i < 14; i++) {
      const x = ((h >> (i % 24)) * (i + 7)) % 400;
      const y = ((h >> ((i * 3) % 24)) * (i + 3)) % 140;
      const s = 18 + ((h >> (i % 16)) % 40);
      tri += '<path d="M' + x + ' ' + (y + s) + 'L' + (x + s / 2) + ' ' + y + 'L' + (x + s) + ' ' + (y + s) + 'Z" fill="white" opacity="' + (0.04 + (i % 5) * 0.02) + '"/>';
    }
    return '<svg class="gen" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 140" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="g' + h + '" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="hsl(' + hue + ',55%,38%)"/><stop offset="1" stop-color="hsl(' + ((hue + 50) % 360) + ',60%,18%)"/></linearGradient></defs>' +
      '<rect width="400" height="140" fill="url(#g' + h + ')"/>' + tri + '</svg>';
  };
  // <div class="img"> that tries the given URLs in order, fading in on success
  U.coverImg = (urls) => '<div class="img" data-src="' + U.esc(urls.filter(Boolean).join('|')) + '"></div>';
  U.loadCovers = (root) => {
    for (const el of (root || document).querySelectorAll('.img[data-src]')) {
      const list = el.dataset.src.split('|').filter(Boolean);
      el.removeAttribute('data-src');
      const tryNext = () => {
        const u = list.shift();
        if (!u) return;
        const im = new Image();
        im.onload = () => {
          el.style.backgroundImage = 'url("' + u + '")';
          requestAnimationFrame(() => el.classList.add('ok'));
        };
        im.onerror = tryNext;
        im.src = u;
      };
      tryNext();
    }
  };
  U.coverUrls = (e, kind) => [e.setId > 0 ? 'reviewer://cover/' + e.setId + '/' + kind : null, 'reviewer://bg/' + e.md5];

  // ---- formatting
  U.pct = (v, d) => (v * 100).toFixed(d == null ? 2 : d) + '%';
  U.signed = (v, d) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(d || 0);
  U.dur = (ms) => {
    const s = Math.round(ms / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  U.ago = (t) => {
    const d = (Date.now() - t) / 1000;
    if (d < 60) return 'just now';
    if (d < 3600) return Math.round(d / 60) + ' min ago';
    if (d < 86400) return Math.round(d / 3600) + ' h ago';
    if (d < 86400 * 30) return Math.round(d / 86400) + ' d ago';
    return new Date(t).toLocaleDateString('en-GB');
  };
  U.date = (t) => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

  // ---- animation helpers
  U.reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  U.easeOutCubic = (x) => 1 - Math.pow(1 - x, 3);
  U.easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  U.easeOutBack = (x) => 1 + 2.70158 * Math.pow(x - 1, 3) + 1.70158 * Math.pow(x - 1, 2);
  // count up numbers in [data-count] elements: data-count="12.5" data-dec="1" data-suffix="%"
  U.countUp = (root) => {
    for (const el of (root || document).querySelectorAll('[data-count]')) {
      const to = parseFloat(el.dataset.count);
      const dec = parseInt(el.dataset.dec || '0', 10);
      const pre = el.dataset.prefix || '';
      const suf = el.dataset.suffix || '';
      el.removeAttribute('data-count');
      if (!isFinite(to) || U.reduced()) {
        el.textContent = pre + (isFinite(to) ? to.toFixed(dec) : '–') + suf;
        continue;
      }
      const t0 = performance.now();
      const step = (now) => {
        const k = Math.min(1, (now - t0) / 750);
        el.textContent = pre + (to * U.easeOutCubic(k)).toFixed(dec) + suf;
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
  };
  U.toast = (text) => {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    document.body.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .3s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 320);
    }, 2200);
  };
})((window.UI = {}));

// the live renderer (renderer.js) runs inside the reviewer as a tab; hub.js tells it when it is visible
window.LiveHost = { active: () => true, resize: null };

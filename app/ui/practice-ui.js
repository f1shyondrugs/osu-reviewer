// Practice tab: weakness profile from your recent plays → a short training plan with drills and
// matching training maps (found and analysed by the main process, see practice.js).
// Registers window.PracticeView; hub.js calls PracticeView.render(ctx).
(function () {
  'use strict';
  const U = window.UI;
  const api = window.trainer || null;
  const esc = U.esc;
  const $ = (id) => document.getElementById(id);
  let maps = null; // { key, cats }
  const LONG = 200; // every fitting map of the list, not a page of picks
  let loading = false;
  let error = '';

  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const median = (a) => {
    if (!a.length) return 0;
    const b = a.slice().sort((x, y) => x - y);
    const m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  };
  const round1 = (v) => Math.round(v * 10) / 10;

  const DRILLS = {
    underaim: ['Aim through the circle: look at its far edge on every jump.', 'Play jump maps a bit below your level and only care about landing in the centre.', 'If it happens on every jump: raise your sensitivity (or shrink your tablet area) a little.'],
    overflick: ['Brake earlier: aim for the near half of the circle.', 'Slow, wide jump maps below your level – land, stop, click.', 'If it happens on every jump: lower your sensitivity a little.'],
    aimmiss: ['Jump maps 0.5★ below your level, no mods – clean landings over speed.', 'Watch your missed jumps in the replay viewer at ¼× to see the pattern.', 'Arrive first, then click: never click while still moving.'],
    noclick: ['Tap along to streams with the music without moving the cursor.', 'Stream maps at a lower BPM, strictly alternating your keys.', 'Count the rhythm (1-and-2-and) in bursts and triples.'],
    early: ['Wait for the approach circle to close – tap to the beat, not to the visual.', 'Maps with a lower AR teach patience and reading.', 'Play a section at 0.75× (HT) and click exactly on the beat.'],
    timing: ['If you are off on every map: run the audio offset wizard in osu! settings.', 'High-OD maps below your level, aim for 98 %+ accuracy.', 'Listen to the hitsounds – they tell you when you are early or late.'],
    sliders: ['Hold every slider until its end and keep the cursor on the ball.', 'Slider-heavy maps: follow the ball, do not cut corners.', 'Watch the purple marks in the replay viewer to see where you let go.'],
    stamina: ['Longer stream maps 0.5★ below your level, full runs without quitting.', 'Relax your hand – tension costs stamina.', 'Do 2–3 stamina runs per session, not more.'],
  };
  // General tab: what each basic skill is and how to train it. min = lowest star rating that has such maps.
  const SKILLS = [
    { id: 'jumps', name: 'Aim', icon: 'crosshair', what: 'Jumps: moving fast to the next circle and stopping on it.', how: ['Look at the next circle, not at your cursor.', 'Stop on the circle, then click. Do not swing through it.', 'Play jump maps a bit below your level and aim for the centre.', 'Keep your sensitivity or tablet area the same for weeks.'], goal: 'You pass three different maps with 95 % or more.' },
    { id: 'alternating', name: 'Alternating', icon: 'keyboard', what: 'Using both keys in turn, so each finger does only half of the work.', how: ['Alternate every note, the slow parts too.', 'Start below your level and keep an even beat.', 'Start each pattern with the same finger when you can.', 'If it gets messy, lower the speed instead of mashing.'], goal: 'You finish a map without falling back to one key.' },
    { id: 'streams', name: 'Streams', icon: 'zap', min: 3.5, what: 'Long runs of close circles, tapped evenly.', how: ['Tap the rhythm on your desk with the music first.', 'Move the cursor smoothly, not from note to note.', 'Begin with a comfortable BPM, then add 5–10 BPM.', 'Stay loose. A tense hand breaks the rhythm.'], goal: 'Your streams stay even to the last note.' },
    { id: 'bursts', name: 'Finger control', icon: 'hand', min: 2.8, what: 'Short groups of 3, 5 or 7 notes mixed with pauses.', how: ['Count each burst while you play it.', 'Start bursts on your usual finger.', 'Practise the hard part slowed down (Half Time).', 'Pick maps with changing rhythms, not only one pattern.'], goal: 'You hit triples and fives without extra clicks.' },
    { id: 'speed', name: 'Speed', icon: 'gauge', what: 'Tapping at a high BPM.', how: ['Short maps and bursts first, no long marathons.', 'Keep your fingers close to the keys and move them little.', 'Raise the BPM by 5 once it is clean.', 'Rest between tries. Tired fingers only learn mistakes.'], goal: 'The new BPM feels normal for a whole map.' },
    { id: 'stamina', name: 'Stamina', icon: 'activity', min: 3.8, what: 'Keeping your tapping and aim stable until the end.', how: ['Warm up for ten minutes first.', 'Play the full map, even after a miss.', 'Two or three hard runs per session are enough.', 'Stop when your hand or arm hurts.'], goal: 'The second half is as accurate as the first.' },
    { id: 'accuracy', name: 'Accuracy', icon: 'timer', what: 'Clicking exactly on the beat, so you get 300s.', how: ['Listen to the hit sounds.', 'Play high-OD maps below your level and aim for 98 %.', 'Check your unstable rate in the replay.', 'Always early or late? Change the offset in osu!.'], goal: '98 % or more on maps at your level.' },
    { id: 'reading', name: 'Reading', icon: 'eye', what: 'Seeing the order of the notes, also when the screen is full.', how: ['Play maps with a lower AR than you are used to.', 'Look ahead at the next notes.', 'Play many different maps instead of learning one by heart.', 'Try Hidden once it feels comfortable.'], goal: 'You can sight-read a new map at your level.' },
    { id: 'sliders', name: 'Sliders', icon: 'spline', what: 'Following sliders and holding them to the end.', how: ['Hold the key until the slider ends.', 'Stay on the ball, above all on long and fast sliders.', 'Watch for reverse arrows.', 'Play slider-heavy maps below your level.'], goal: 'No slider breaks for a whole map.' },
  ];
  const LEVELS = [['easy', 'Easier', -1.1, -0.35], ['mine', 'Your level', -0.4, 0.3], ['hard', 'Harder', 0.25, 1]];
  const pref = (k, d) => { try { return localStorage.getItem('practice.' + k) || d; } catch (e) { return d; } };
  const keep = (k, v) => { try { localStorage.setItem('practice.' + k, v); } catch (e) { /* private mode */ } };
  let tab = pref('tab', 'you');
  let skill = pref('skill', 'jumps');
  let level = 'mine';
  const general = new Map(); // request key -> list of maps ('' error entry while offline)

  const ICON = { jumps: 'crosshair', streams: 'zap', reading: 'eye', accuracy: 'timer', sliders: 'spline', stamina: 'activity' };

  // ------------------------------------------------------------ profile
  function profile(ctx) {
    const sums = ctx.sums.slice().sort((a, b) => b.date - a.date).slice(0, 25);
    if (!sums.length) return null;
    const starsOf = (s) => ctx.starsFor({ setId: s.setId, md5: s.md5, beatmapId: 0 });
    const good = sums.filter((s) => !s.failed && s.acc >= 0.85).map(starsOf).filter((v) => v > 0);
    const any = sums.map(starsOf).filter((v) => v > 0);
    const level = good.length >= 3 ? median(good) : any.length ? median(any) : 3.5;
    const objs = sums.reduce((a, s) => a + s.objects * (s.reach || 1), 0) || 1;
    const rate = (keys) => (100 * sums.reduce((a, s) => a + keys.reduce((b, k) => b + ((s.causes || {})[k] || 0), 0), 0)) / objs;
    const worst = (f) => sums.filter((s) => f(s) != null).sort((a, b) => f(b) - f(a))[0];
    const tipShare = (id) => sums.filter((s) => (s.tips || []).includes(id)).length / sums.length;
    const W = [];
    const add = (w) => W.push(w);
    const L = level;
    const win = (a, b) => [Math.max(0.5, round1(L + a)), round1(L + b)];

    const aims = sums.filter((s) => s.aim);
    if (aims.length >= 3) {
      const a = mean(aims.map((s) => s.aim.along));
      if (Math.abs(a) >= 0.08) {
        const short = a < 0;
        add({
          id: short ? 'underaim' : 'overflick', cat: 'jumps', sev: Math.min(1, Math.abs(a) / 0.3),
          title: short ? 'Aim through the circle' : 'Stop overflicking',
          why: 'On jumps you land ' + Math.round(Math.abs(a) * 100) + ' % of the circle radius ' + (short ? 'short of' : 'past') + ' the centre (avg of ' + aims.length + ' plays).',
          window: win(-0.6, 0.2), example: worst((s) => (s.aim ? (short ? -s.aim.along : s.aim.along) : null)),
        });
      }
    }
    const am = rate(['aim', 'skipped']);
    if (am >= 0.8) add({ id: 'aimmiss', cat: 'jumps', sev: Math.min(1, am / 4), title: 'Land your jumps', why: round1(am) + ' misses per 100 objects come from clicking next to the circle.', window: win(-0.6, 0.2), example: worst((s) => ((s.causes || {}).aim || 0) / s.objects) });
    const nc = rate(['noclick', 'noclick-there']);
    if (nc >= 0.6) add({ id: 'noclick', cat: 'streams', sev: Math.min(1, nc / 3), title: 'Keep tapping', why: round1(nc) + ' misses per 100 objects are notes you never clicked – rhythm or tapping falls apart.', window: win(-0.2, 0.8), example: worst((s) => (((s.causes || {}).noclick || 0) + ((s.causes || {})['noclick-there'] || 0)) / s.objects) });
    const er = rate(['early', 'notelock']);
    if (er >= 0.5) add({ id: 'early', cat: 'reading', sev: Math.min(1, er / 2), title: 'Wait for the beat', why: round1(er) + ' misses per 100 objects are clicks far too early (incl. notelock).', window: win(-0.8, 0), example: worst((s) => (((s.causes || {}).early || 0) + ((s.causes || {}).notelock || 0)) / s.objects) });
    const tim = sums.filter((s) => s.timing);
    if (tim.length >= 3) {
      const m = mean(tim.map((s) => s.timing.mean));
      const ur = mean(tim.map((s) => s.timing.ur));
      const sevT = Math.abs(m) >= 5 ? Math.min(1, (Math.abs(m) - 3) / 15) : 0;
      const sevU = Math.max(0, Math.min(1, (ur - 160) / 260));
      if (Math.max(sevT, sevU) > 0.15) {
        add({
          id: 'timing', cat: 'accuracy', sev: Math.max(sevT, sevU), title: sevT >= sevU ? 'Fix your timing offset' : 'More consistent clicks',
          why: 'You click ' + Math.abs(round1(m)) + ' ms ' + (m < 0 ? 'early' : 'late') + ' on average, unstable rate ' + Math.round(ur) + '.',
          window: win(-1, -0.2), example: worst((s) => (s.timing ? Math.abs(s.timing.mean) + s.timing.ur / 20 : null)),
        });
      }
    }
    const br = mean(sums.filter((s) => s.sliders >= 5).map((s) => s.breakRate));
    const tails = tipShare('sliderend');
    const sevS = Math.max(br / 6, tails * 0.6);
    if (sevS > 0.15) add({ id: 'sliders', cat: 'sliders', sev: Math.min(1, sevS), title: 'Hold your sliders', why: round1(br) + ' slider breaks per 100 sliders' + (tails ? ', missed slider ends in ' + Math.round(tails * 100) + ' % of plays' : '') + '.', window: win(-0.7, 0.1), example: worst((s) => s.breakRate) });
    const st = tipShare('stamina');
    if (st >= 0.15) add({ id: 'stamina', cat: 'stamina', sev: Math.min(1, st * 1.5), title: 'Build stamina', why: 'In ' + Math.round(st * 100) + ' % of your plays the second half is clearly less accurate.', window: win(-0.6, 0.4), example: null });

    // one focus per training category, strongest first
    const byCat = new Map();
    for (const w of W.sort((a, b) => b.sev - a.sev)) {
      const have = byCat.get(w.cat);
      if (!have) byCat.set(w.cat, Object.assign(w, { also: [] }));
      else have.also.push(w); // same training category: shown as an extra finding on that card
    }
    return { level, plays: sums.length, focus: [...byCat.values()].slice(0, 3) };
  }

  // ------------------------------------------------------------- render
  function render(ctx) {
    const el = $('v-practice');
    const pr = profile(ctx);
    const tabs = '<div class="ptabs">' + [['you', 'For you'], ['general', 'General']].map(([id, label]) =>
      '<button class="chip' + (tab === id ? ' on' : '') + '" data-ptab="' + id + '">' + label + '</button>').join('') + '</div>';
    const head = (sub) => '<div class="phead"><h1>Practice</h1>' + tabs + '<span class="sub">' + sub + '</span></div>';
    const wire = () => {
      for (const b of el.querySelectorAll('[data-ptab]')) b.onclick = () => {
        tab = b.dataset.ptab;
        keep('tab', tab);
        render(ctx);
      };
    };
    if (tab === 'general') return renderGeneral(ctx, el, head, wire, pr);
    if (!pr) {
      el.innerHTML = head('your training plan') + emptyBox('No plays analysed yet', 'Play a few maps – your plan builds itself from your replays. Until then, try the General tab.');
      return wire();
    }
    if (!pr.focus.length) {
      el.innerHTML = head('plan from your last ' + pr.plays + ' plays') + emptyBox('Nothing stands out', 'No clear weakness in your recent plays – push your star rating a little.');
      return wire();
    }
    const key = JSON.stringify(pr.focus.map((f) => [f.cat, f.window]));
    el.innerHTML = head('plan from your last ' + pr.plays + ' plays · your level ' + pr.level.toFixed(2) + '★ (median of passes with ≥ 85 %)') +
      '<div class="plan grow stagger">' + pr.focus.map((f, i) => card(f, i)).join('') + '</div>';
    for (const b of el.querySelectorAll('[data-example]')) b.onclick = () => ctx.openReplay(b.dataset.example);
    wire();
    U.loadCovers(el);
    if (maps && maps.key === key) fillMaps(pr);
    else if (!loading) loadMaps(ctx, pr, key);
    else fillMaps(pr);
  }
  const CAT_NAME = { jumps: 'Aim · jumps', streams: 'Tapping · streams', reading: 'Reading', accuracy: 'Accuracy', sliders: 'Sliders', stamina: 'Stamina' };
  // every card has the same blocks in the same place: head · why · actions · drills · maps
  function card(f, i) {
    const drills = (DRILLS[f.id] || []).concat((f.also || []).map((x) => (DRILLS[x.id] || [])[0]).filter(Boolean)).slice(0, 3);
    const sevTxt = f.sev >= 0.66 ? 'big' : f.sev >= 0.33 ? 'medium' : 'small';
    return '<div class="card pcard u" style="--i:' + i + '">' +
      '<div class="pHead"><span class="pNum">' + (i + 1) + '</span><span class="pIco">' + U.icon(ICON[f.cat] || 'target') + '</span>' +
      '<div class="pT"><b>' + esc(f.title) + '</b><small>' + esc(CAT_NAME[f.cat] || f.cat) + ' · ' + sevTxt + ' problem</small></div>' +
      '<div class="sev" title="How big this problem is in your recent plays"><i style="width:' + Math.round(f.sev * 100) + '%"></i></div></div>' +
      '<div class="why">' + esc(f.why) + (f.also || []).slice(0, 1).map((x) => '<span class="also">' + U.icon('info') + esc(x.why) + '</span>').join('') + '</div>' +
      '<div class="pActs">' + (f.example ? '<button class="btn small" data-example="' + f.example.id + '">' + U.icon('play') + 'Show me in my worst replay</button>'
        : '<button class="btn small" disabled>' + U.icon('play') + 'No example replay</button>') +
      '<span class="chip">' + U.icon('star') + f.window[0].toFixed(1) + '–' + f.window[1].toFixed(1) + '★</span></div>' +
      '<div class="pSec">' + U.icon('list-checks') + 'Drills</div><ul class="drills">' + drills.map((d) => '<li>' + U.icon('check') + '<span>' + esc(d) + '</span></li>').join('') + '</ul>' +
      '<div class="pSec">' + U.icon('map') + 'Training maps<span class="sp"></span><span class="pCount" data-count-for="' + f.cat + '"></span></div>' +
      '<div class="pmaps" data-cat="' + f.cat + '"><div class="mut">Finding maps …</div></div></div>';
  }
  function mapTip(m) {
    const f = m.feat || {};
    const rows = [];
    if (f.jumpShare !== undefined) rows.push(['Jumps', Math.round(f.jumpShare * 100) + '%'], ['Streams', Math.round(f.streamShare * 100) + '%'], ['Sliders', Math.round(f.sliderShare * 100) + '%']);
    rows.push(['AR / OD / CS', [f.ar, f.od, f.cs].map((v) => (v === undefined ? '–' : +(+v).toFixed(1))).join(' / ')], ['BPM · length', (f.bpm || '–') + ' · ' + U.dur((f.length || m.length || 0) * 1000)]);
    if (f.maxRun) rows.push(['Longest stream', f.maxRun + ' notes']);
    const bg = 'background-image:linear-gradient(180deg, rgba(12,8,11,.05), rgba(12,8,11,.92)),url(&quot;reviewer://cover/' + m.setId + '/card@2x&quot;)';
    return '<div class="tt-banner" style="' + bg + '"><div class="tt-bt"><b>' + esc(m.title) + '</b><span>' + U.starBadge(m.stars) + esc(m.version) + '</span></div></div>' +
      '<div class="tt-body"><div class="tt-meta">' + esc(m.artist) + ' · mapped by ' + esc(m.creator || '?') + '</div>' +
      '<div class="tt-grid">' + rows.map((r) => '<span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b>').join('') + '</div>' +
      (m.why && m.why.length ? '<div class="tt-hint">' + U.icon('users') + 'Recommended by ' + esc(m.why.slice(0, 2).join(', ')) + '</div>' : '') + '</div>';
  }
  async function loadMaps(ctx, pr, key) {
    if (!api || !api.practiceMaps) return;
    loading = true;
    const res = await api.practiceMaps({
      cats: pr.focus.map((f) => ({ id: f.cat, lo: f.window[0], hi: f.window[1], n: LONG })),
      played: ctx.played,
    });
    loading = false;
    if (!res || !res.ok) {
      error = res && res.error === 'offline' ? 'Online features are turned off (gear menu).' : 'Could not reach the beatmap mirror.';
      maps = { key, cats: {} };
    } else maps = { key, cats: res.cats || {} };
    if (ctx.isActive()) fillMaps(pr);
  }
  function renderGeneral(ctx, el, head, wire, pr) {
    const sk = SKILLS.find((s) => s.id === skill) || SKILLS[0];
    const mine = pr ? pr.level : 3;
    const range = (id) => {
      const l = LEVELS.find((x) => x[0] === id);
      const lo = Math.max(sk.min || 0.5, round1(mine + l[2]));
      return [lo, Math.max(round1(mine + l[3]), round1(lo + 0.7))];
    };
    const win = range(level);
    el.innerHTML = head('the basics · pick a skill') +
      '<div class="skills">' + SKILLS.map((s) => '<button class="chip' + (s === sk ? ' on' : '') + '" data-skill="' + s.id + '">' + U.icon(s.icon) + esc(s.name) + '</button>').join('') + '</div>' +
      '<div class="gen grow"><div class="card pcard guide"><div class="gHead"><span class="pIco">' + U.icon(sk.icon) + '</span><div><h2>' + esc(sk.name) + '</h2><p>' + esc(sk.what) + '</p></div></div>' +
      '<div class="pSec">' + U.icon('list-checks') + 'How to practise</div><ul class="drills">' + sk.how.map((d) => '<li>' + U.icon('check') + '<span>' + esc(d) + '</span></li>').join('') + '</ul>' +
      '<div class="pSec">' + U.icon('trophy') + 'Move up when</div><p class="goal">' + esc(sk.goal) + '</p></div>' +
      '<div class="card pcard gMaps"><div class="gLevels">' + LEVELS.map((l) => '<button class="chip' + (level === l[0] ? ' on' : '') + '" data-level="' + l[0] + '">' + l[1] + '</button>').join('') +
      '<span class="mut">' + win[0].toFixed(1) + '–' + win[1].toFixed(1) + '★' + (sk.min && win[0] === sk.min ? ' · such maps start here' : '') + '</span></div>' +
      '<div class="pmaps" data-general><div class="mut">Finding maps …</div></div></div></div>';
    wire();
    for (const b of el.querySelectorAll('[data-skill]')) b.onclick = () => {
      skill = b.dataset.skill;
      keep('skill', skill);
      level = 'mine';
      render(ctx);
    };
    for (const b of el.querySelectorAll('[data-level]')) b.onclick = () => {
      level = b.dataset.level;
      render(ctx);
    };
    const key = [sk.id, win[0], win[1]].join('|');
    const box = el.querySelector('[data-general]');
    const show = (res) => {
      if (res.list.length) fillList(box, res.list);
      else box.innerHTML = '<div class="mut">' + esc(res.error || 'No such maps at this level. Try Harder.') + '</div>';
    };
    if (general.has(key)) return show(general.get(key));
    if (!api || !api.practiceMaps) return;
    api.practiceMaps({ cats: [{ id: sk.id, lo: win[0], hi: win[1], n: LONG }], played: ctx.played }).then((r) => {
      const res = r && r.ok ? { list: (r.cats || {})[sk.id] || [] } : { list: [], error: 'Could not load the maps.' };
      if (r && r.ok) general.set(key, res);
      // only if the same selection is still on screen
      if (box.isConnected) show(res);
    });
  }
  function fillMaps(pr) {
    for (const box of document.querySelectorAll('#v-practice .pmaps[data-cat]')) {
      if (loading) continue;
      const list = (maps && maps.cats[box.dataset.cat]) || [];
      if (!list.length) {
        box.innerHTML = '<div class="mut">' + esc(error || 'No fitting maps in the list for this level yet.') + '</div>';
        continue;
      }
      const cnt = document.querySelector('#v-practice [data-count-for="' + box.dataset.cat + '"]');
      if (cnt) cnt.textContent = list.length + (list[0] && list[0].curated ? ' from community lists' : ' found');
      fillList(box, list);
    }
  }
  // long lists: fetch a cover only once its row is (nearly) on screen
  function lazyCovers(box) {
    if (!window.IntersectionObserver) return U.loadCovers(box);
    const io = new IntersectionObserver((seen) => {
      for (const e of seen) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        U.loadCovers(e.target);
      }
    }, { root: box, rootMargin: '200px' });
    for (const row of box.querySelectorAll('.pmap')) io.observe(row);
  }
  function fillList(box, list) {
      box.innerHTML = list.map((m, i) => {
        const f = m.feat || {};
        const meta = [(f.bpm || '?') + ' BPM', U.dur((f.length || m.length || 0) * 1000)];
        return '<div class="pmap" style="--i:' + Math.min(i, 12) + '" data-i="' + i + '"><div class="thumb">' + U.coverImg(['reviewer://cover/' + m.setId + '/list@2x']) + '</div>' +
          '<div class="pmMain"><b>' + esc(m.title) + '</b><span>' + U.starBadge(m.stars) + '<em>' + esc(m.version) + '</em><small>' + esc(meta.join(' · ')) + '</small></span></div>' +
          '<span class="pmKey">' + esc(m.key || '') + '</span>' +
          '<div class="pAct">' + (m.installed ? '<span class="have" title="Already in your osu! library">' + U.icon('check') + '</span>'
            : '<button class="iconBtn sm" title="Download &amp; import into osu!" data-get="' + m.setId + '">' + U.icon('download') + '</button>') +
          '<button class="iconBtn sm" title="Open on osu.ppy.sh" data-url="https://osu.ppy.sh/beatmapsets/' + m.setId + '#osu/' + m.beatmapId + '">' + U.icon('external-link') + '</button></div></div>';
      }).join('');
      lazyCovers(box);
      if (window.Charts && window.Charts.bindTip) for (const row of box.querySelectorAll('.pmap')) window.Charts.bindTip(row, () => mapTip(list[+row.dataset.i]));
      for (const b of box.querySelectorAll('[data-url]')) b.onclick = () => api && api.openUrl(b.dataset.url);
      for (const b of box.querySelectorAll('[data-get]')) {
        b.onclick = async () => {
          b.disabled = true;
          b.classList.add('busy');
          U.toast('Downloading map …');
          const r = await api.practiceGet(+b.dataset.get);
          b.classList.remove('busy');
          if (r && r.ok) {
            b.outerHTML = '<span class="have" title="Sent to osu!">' + U.icon('check') + '</span>';
            U.toast('Sent to osu! – it imports the map');
          } else {
            b.disabled = false;
            U.toast('Download failed' + (r && r.error ? ': ' + r.error : ''));
          }
        };
      }
  }
  function emptyBox(title, text) {
    return '<div class="empty"><div>' + U.icon('target', 'big') + '<h1>' + esc(title) + '</h1><p class="sub">' + esc(text) + '</p></div></div>';
  }

  window.PracticeView = { render, profile };
})();

// Dev smoke test of the hub UI in jsdom with a fake main-process API and real replays.
// usage: NODE_PATH=/tmp/jsd/node_modules node test/hub-smoke.js <dir with .osr + <md5>.osu>
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const dir = process.argv[2];
const app = path.join(__dirname, '..', 'app');
const html = fs.readFileSync(path.join(app, 'analysis.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '');
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'file:///app/analysis.html' });
const w = dom.window;
const errors = [];
w.addEventListener('error', (e) => errors.push(String(e.message)));
// canvas stub: every method is a no-op, gradients too
const noop = () => {};
const ctx = new Proxy({}, {
  get: (_t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop: noop }) : k === 'measureText' ? () => ({ width: 50 }) : noop),
  set: () => true,
});
w.HTMLCanvasElement.prototype.getContext = () => ctx;
w.matchMedia = () => ({ matches: true, addListener: noop });
w.TextDecoder = require('util').TextDecoder; // Electron has it; jsdom does not
w.HTMLMediaElement.prototype.play = () => Promise.resolve();
w.HTMLMediaElement.prototype.pause = noop;
w.HTMLMediaElement.prototype.load = noop;
w.AudioContext = class { constructor() { this.sampleRate = 44100; this.state = 'running'; this.destination = {}; } createBuffer(c, n) { const d = new Float32Array(n); return { getChannelData: () => d }; } createBufferSource() { return { connect: (x) => x, start: noop }; } createGain() { return { gain: {}, connect: (x) => x }; } resume() {} };
Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => 800 });
Object.defineProperty(w.HTMLElement.prototype, 'clientHeight', { get: () => 400 });

const R = require(path.join(app, 'replay.js'));
const A = require(path.join(app, 'analysis.js'));
const crypto = require('crypto');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.osr'));
const entries = [];
const raw = {};
for (const f of files) {
  const b = fs.readFileSync(path.join(dir, f));
  const h = R.readHeader(b);
  const id = crypto.createHash('sha1').update(f).digest('hex').slice(0, 16);
  const osuF = path.join(dir, h.beatmapMd5 + '.osu');
  const osu = fs.existsSync(osuF) ? fs.readFileSync(osuF, 'utf8') : null;
  const meta = (k) => (osu && (new RegExp('^' + k + ':(.*)$', 'm').exec(osu) || [])[1] || '').trim();
  const n = h.n300 + h.n100 + h.n50 + h.nMiss;
  entries.push({ id, mtimeMs: 1, md5: h.beatmapMd5, player: h.player, date: h.timestamp, mods: R.modList(h.mods), n300: h.n300, n100: h.n100, n50: h.n50, miss: h.nMiss, combo: h.maxCombo,
    acc: A.lazerAccuracy(R.readScoreInfo(b)) || (300 * h.n300 + 100 * h.n100 + 50 * h.n50) / (300 * n),
    rank: (R.readScoreInfo(b) || {}).rank || '', title: meta('Title'), artist: meta('Artist'), version: meta('Version'), creator: meta('Creator'),
    setId: +meta('BeatmapSetID') || 0, beatmapId: +meta('BeatmapID') || 0, hasMap: !!osu });
  raw[id] = { osr: new Uint8Array(b), osu };
}
let stored = {};
let practiceReq = null;
const listeners = {};
w.trainer = {
  anaInit: async () => ({ autoAnalysis: true, onlineInfo: true }),
  listReplays: async () => ({ replays: entries.slice().sort((a, b) => b.date - a.date), scanning: false }),
  loadReplay: async (id) => ({ ok: true, osr: raw[id].osr, osu: raw[id].osu }),
  loadMapByMd5: async () => null,
  getSummaries: async () => stored,
  putSummaries: (l) => l.forEach((s) => (stored[s.id] = s)),
  getSetInfo: async (id) => ({ status: 'ranked', beatmaps: [{ id: 0, checksum: entries.find((e) => e.setId === id).md5, stars: 4.2, cs: 4, ar: 9, od: 8, hp: 5, bpm: 180, length: 120 }] }),
  setAnaSettings: noop, anaStats: (o) => (o.error ? errors.push('anaStats: ' + JSON.stringify(o)) : null),
  onAnaOpen: (cb) => (listeners.open = cb), onAnaNew: (cb) => (listeners.nw = cb),
  practiceMaps: (req) => { const { Practice } = require(path.join(app, 'practice.js')); practiceReq = req; return new Practice({ dir: '/tmp/prtest', fetch: (u, o) => fetch(u, o) }).build(req); },
  practiceGet: async () => ({ ok: true }), openUrl: async () => true,
  // live renderer (renderer.js)
  getInit: async () => ({ mode: 'window', settings: {}, hotkeys: { overlay: 'Ctrl+Alt+O' } }), fetchBeatmap: async () => ({ ok: false }),
  setSettings: noop, stats: noop, onSettings: noop, onToast: noop, onTosu: (cb) => (listeners.tosu = cb),
};
for (const f of ['parser.js', 'replay.js', 'analysis.js', 'ui/icons.js', 'ui/util.js', 'ui/charts.js', 'renderer.js', 'analysis-ui.js', 'ui/practice-ui.js', 'ui/hub.js']) {
  try {
    w.eval(fs.readFileSync(path.join(app, f), 'utf8'));
  } catch (e) {
    errors.push(f + ': ' + e.stack);
  }
}
const $ = (s) => w.document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await sleep(3000);
  console.log('summaries', Object.keys(stored).length, 'of', entries.length);
  console.log('start view', [...w.document.querySelectorAll('.view.on')].map((v) => v.id).join(','), 'live canvas', !!$('#v-live #view'), 'panel fields', $('#panel').querySelectorAll('label').length);
  $('.tab[data-v="progress"]').click();
  await sleep(300);
  const prog = $('#v-progress');
  console.log('dash', !!prog.querySelector('.dash .side'), 'recent minis', prog.querySelectorAll('.mini').length);
  console.log('progress tiles', prog.querySelectorAll('.tile').length, 'charts', prog.querySelectorAll('canvas[data-metric]').length, 'rows', prog.querySelectorAll('.rrow').length);
  console.log('trends', [...prog.querySelectorAll('.chartCard .trend')].map((t) => t.textContent).join(' | '));
  console.log('bars', [...prog.querySelectorAll('.barRow span')].map((t) => t.textContent).join(', '));
  $('.tab[data-v="practice"]').click();
  await sleep(6000);
  const pv = $('#v-practice');
  console.log('practice cards', pv.querySelectorAll('.pcard').length, 'titles', [...pv.querySelectorAll('.pHead b')].map((b) => b.textContent).join(' | '));
  console.log('practice why', [...pv.querySelectorAll('.why')].map((b) => b.textContent).join(' | '));
  console.log('practice req', JSON.stringify(practiceReq && practiceReq.cats));
  console.log('practice maps', [...pv.querySelectorAll('.pmaps')].map((b) => b.dataset.cat + ':' + b.querySelectorAll('.pmap').length + ' ' + (b.querySelector('.mut') ? b.querySelector('.mut').textContent : '') + ' ' + [...b.querySelectorAll('.pmap b')].slice(0, 3).map((x) => x.textContent).join(', ')).join(' || '));
  // General tab: skills, levels, and back
  const list = () => [...pv.querySelectorAll('.pmap b')].slice(0, 2).map((x) => x.textContent).join(', ');
  pv.querySelector('[data-ptab="general"]').click();
  await sleep(400);
  console.log('general skills', pv.querySelectorAll('[data-skill]').length, '| maps', pv.querySelectorAll('.pmap').length, list());
  pv.querySelector('[data-skill="streams"]').click();
  await sleep(400);
  console.log('streams', pv.querySelector('.gLevels .mut').textContent, '| maps', pv.querySelectorAll('.pmap').length, list());
  pv.querySelector('[data-level="hard"]').click();
  await sleep(400);
  console.log('harder', pv.querySelector('.gLevels .mut').textContent, '| maps', pv.querySelectorAll('.pmap').length);
  pv.querySelector('[data-ptab="you"]').click();
  await sleep(300);
  console.log('back to for-you, cards', pv.querySelectorAll('.pcard.u').length);
  $('.tab[data-v="maps"]').click();
  await sleep(200);
  console.log('maps cards', $('#v-maps').querySelectorAll('.mcard').length, 'view on', $('#v-maps').classList.contains('on'));
  const cards = [...$('#v-maps').querySelectorAll('.mcard')];
  const big = cards.find((c) => c.textContent.includes('Backstabber')) || cards[0];
  big.click();
  await sleep(300);
  const mv = $('#v-map');
  console.log('map view', mv.classList.contains('on'), 'title', mv.querySelector('h1') && mv.querySelector('h1').textContent, 'diffTabs', mv.querySelectorAll('.diffTab').length, 'attempts', mv.querySelectorAll('.arow').length, 'heat', !!mv.querySelector('#heatCv'), 'charts', mv.querySelectorAll('canvas[data-metric]').length);
  const tabs = mv.querySelectorAll('.diffTab');
  if (tabs.length > 1) { tabs[tabs.length - 1].click(); await sleep(200); console.log('diff switched, attempts now', mv.querySelectorAll('.arow').length); }
  mv.querySelector('.arow').click();
  await sleep(600);
  console.log('replay view', $('#v-replay').classList.contains('on'), 'tips', $('#tips').querySelectorAll('.tip').length, 'hero', !!$('#rvHero .grade'), 'charts', $('#charts').querySelectorAll('.card').length);
  $('#rvBack').click();
  await sleep(200);
  console.log('tips text', $('#tips .tip .tt') && $('#tips .tip .tt').textContent);
  console.log('back ->', [...w.document.querySelectorAll('.view.on')].map((v) => v.id).join(','));
  $('.tab[data-v="replays"]').click();
  await sleep(200);
  console.log('replays rows', $('#v-replays').querySelectorAll('.rrow').length);
  $('#q').value = 'backstabber';
  $('#q').dispatchEvent(new w.Event('input'));
  await sleep(300);
  console.log('search rows', $('#v-replays').querySelectorAll('.rrow').length);
  listeners.open({ id: entries[0].id, seek: 30000 });
  await sleep(600);
  console.log('ana:open ->', [...w.document.querySelectorAll('.view.on')].map((v) => v.id).join(','));
  // viewer: mistake walkthrough, settings, timeline zoom
  console.log('mistakes', $('#mCnt').textContent);
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'KeyN' }));
  await sleep(4000);
  console.log('after N: mistake', $('#mIdx').textContent, 'of', $('#mCnt').textContent);
  $('#bOpts').click();
  await sleep(100);
  console.log('opts open', !$('#rvOpts').classList.contains('hidden'), 'fields', $('#rvOpts').querySelectorAll('[data-o]').length);
  const lvl = $('#rvOpts select[data-o="level"]');
  lvl.value = 'all';
  lvl.dispatchEvent(new w.Event('change'));
  console.log('level all -> mistakes', $('#mCnt').textContent);
  const ck = $('#rvOpts input[data-o="clicks"]');
  ck.checked = true;
  ck.dispatchEvent(new w.Event('change'));
  $('#timeline').dispatchEvent(new w.WheelEvent('wheel', { deltaY: -400, clientX: 300, bubbles: true, cancelable: true }));
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'Space' }));
  await sleep(1500);
  console.log('played with zoom + clicks, time', $('#time').textContent);
  // gameplay zoom: wheel, buttons, follow, reset
  $('#viewer').dispatchEvent(new w.WheelEvent('wheel', { deltaY: -600, clientX: 400, clientY: 200, bubbles: true, cancelable: true }));
  await sleep(100);
  const z1 = $('#zLab').textContent;
  $('#zIn').click();
  $('#zFollow').click();
  await sleep(600);
  const z2 = $('#zLab').textContent + ' follow=' + $('#zFollow').classList.contains('on');
  $('#viewer').dispatchEvent(new w.MouseEvent('mousedown', { clientX: 300, clientY: 200, bubbles: true }));
  w.dispatchEvent(new w.MouseEvent('mousemove', { clientX: 250, clientY: 180, bubbles: true }));
  w.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'Digit0' }));
  await sleep(100);
  console.log('zoom', z1, '->', z2, '-> reset', $('#zLab').textContent);
  // walkthrough keeps your speed and resets the mistake zoom when skipping on
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'Digit3' }));
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'KeyN' }));
  await sleep(5000);
  const zFreeze = $('#zLab').textContent;
  w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'KeyN' }));
  await sleep(50);
  console.log('walk zoom at freeze', zFreeze, '-> after N', $('#zLab').textContent, 'speed', $('.sp.on') && $('.sp.on').dataset.s);
  console.log('ERRORS', errors.length ? errors.join('\n') : 'none');
  process.exit(0);
})();

// Self-test: decodes the synthetic replay (LZMA + .osr) and checks that the analysis finds exactly the
// mistakes that were built into it (see make-fixture.py). Run: npm test
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../app/parser.js');
const R = require('../app/replay.js');
const A = require('../app/analysis.js');

const dir = path.join(__dirname, 'fixtures');
const rep = R.parseOsr(fs.readFileSync(path.join(dir, 'synth.osr')));
const res = A.analyze(P.parseOsu(fs.readFileSync(path.join(dir, 'synth.osu'), 'utf8')), rep);

let failed = 0;
function check(label, ok, got) {
  console.log((ok ? 'ok   ' : 'FAIL ') + label + (ok ? '' : '  (got ' + JSON.stringify(got) + ')'));
  if (!ok) failed++;
}
const byIdx = (i) => res.objects.find((o) => o.i === i);

check('replay header', rep.player === 'selftest' && rep.n300 === 3 && rep.nMiss === 2, rep);
check('frames decoded', rep.frames.n > 600 && rep.frames.t[rep.frames.n - 1] === 6500, rep.frames.n);
check('judgements 3/2/0/2', JSON.stringify(res.counts) === JSON.stringify({ great: 3, ok: 2, meh: 0, miss: 2 }), res.counts);
check('circle 2 hit 80 ms late', Math.abs(byIdx(1).off - 80) < 1 && byIdx(1).res === 'ok', byIdx(1));
check('circle 3 missed by overshooting', byIdx(2).cause === 'aim' && byIdx(2).aim.along > 50, byIdx(2));
check('circle 4 not clicked although cursor was there', byIdx(3).cause === 'noclick-there', byIdx(3).cause);
check('slider 1 fully tracked', res.sliders.ticks.total === 2 && res.sliders.ticks.hit === 1 && res.sliders.tailsHit === 1, res.sliders);
check('slider 2 key released early', res.sliders.breaks === 1 && res.sliders.released === 1 && res.sliders.tailMiss === 1, res.sliders);
check('last circle 70 ms early', Math.abs(byIdx(6).off + 70) < 1 && byIdx(6).res === 'ok', byIdx(6));
check('aim-miss tip present', res.tips.some((t) => t.id === 'aimmiss'), res.tips.map((t) => t.id));
check('slider-break tip present', res.tips.some((t) => t.id === 'sliderbreak'), res.tips.map((t) => t.id));

// accuracy like osu!lazer shows it: slider ticks (30) and slider ends (150) count, not only 300/100/50/miss
const acc = A.lazerAccuracy({ statistics: { great: 9, ok: 1, large_tick_hit: 4, slider_tail_hit: 2 }, maximum_statistics: { great: 10, large_tick_hit: 4, slider_tail_hit: 2 } });
check('lazer accuracy includes ticks and ends', Math.abs(acc - 3220 / 3420) < 1e-9, acc);
check('no score info in a replay without the lazer block', R.readScoreInfo(fs.readFileSync(path.join(dir, 'synth.osr'))) === null);

// Linux: tosu gets its own config (no dashboard on every start), and the ptrace block is recognised
const os = require('os');
const linux = require('../app/linux.js');
const { Library } = require('../app/library.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-test-'));
const env = linux.tosuEnv(tmp, { A: '1' });
check('tosu dashboard off in its own config folder', env.A === '1' && /OPEN_DASHBOARD_ON_STARTUP=false/.test(fs.readFileSync(path.join(env.XDG_CONFIG_HOME, 'tosu', 'tosu.env'), 'utf8')), env.XDG_CONFIG_HOME);
const proc = path.join(tmp, 'proc');
const put = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(proc, file)), { recursive: true });
  fs.writeFileSync(path.join(proc, file), text);
};
put('sys/kernel/yama/ptrace_scope', '1\n');
put('10/comm', 'MainThread\n');
put('10/cmdline', './tosu\0');
put('10/status', 'CapEff:\t0000000000000000\n');
check('no ptrace warning while osu! is closed', linux.ptraceBlocked(proc) === false);
put('11/comm', 'osu!\n');
check('ptrace block detected', linux.ptraceBlocked(proc) === true);
put('10/status', 'CapEff:\t0000000000080000\n');
check('tosu with cap_sys_ptrace is fine', linux.ptraceBlocked(proc) === false);
put('10/status', 'CapEff:\t0000000000000000\n');
put('sys/kernel/yama/ptrace_scope', '0\n');
check('ptrace_scope 0 is fine', linux.ptraceBlocked(proc) === false);

// Linux: new replays in osu!lazer's file store are found by polling (no recursive fs.watch)
(async () => {
  // pp counter: run pp from tosu, total from the profile page, gain counted from the first total
  const { PpTracker } = require('../app/pp.js');
  const { profilePp } = require('../app/online.js');
  check('total pp read from the profile page', profilePp('<div data-initial-data="{&quot;user&quot;:{&quot;statistics&quot;:{&quot;pp&quot;:1185.4}}}"></div>') === 1185.4);
  const totals = [1000.2, 1012.9];
  const tracker = new PpTracker({ fetchTotal: () => Promise.resolve(totals.shift()), delays: [1] });
  const msg = (name, pp) => ({ state: { name }, profile: { id: 7, pp: 990 }, performance: { accuracy: { 95: 100, 98: 130, 99: 140, 100: 155.4 } }, play: { pp: { current: pp, fc: 120 }, hits: { 100: 4, 50: 1, 0: 2 } }, resultsScreen: { pp: { current: pp, fc: pp } } });
  let v = tracker.update(msg('menu', 0));
  check('pp counter hidden in the menu', v.active === false && v.total === 990, v);
  v = tracker.update(msg('selectPlay', 0));
  check('song select shows what the map is worth', v.active && v.mode === 'map' && v.scale.join() === '100,130,140,155', v);
  await new Promise((r) => setTimeout(r, 5));
  v = tracker.update(msg('play', 87.6));
  check('pp counter shows run, hits, if-FC and total', v.active && v.mode === 'run' && v.now === 88 && v.fc === 120 && v.h100 === 4 && v.h50 === 1 && v.miss === 2 && v.total === 1000 && v.gain === 0, v);
  tracker.update(msg('resultScreen', 95));
  await new Promise((r) => setTimeout(r, 30));
  v = tracker.update(msg('resultScreen', 95));
  check('total and gain refreshed after the play', v.result && v.total === 1013 && v.gain === 13, v);
  const { FIT } = require('../app/practice.js');
  const db = require('../app/data/practice-maps.json').maps;
  for (const id of ['alternating', 'bursts', 'speed']) check('practice maps exist for ' + id, db.filter((m) => m.st >= 4 && m.st <= 5 && FIT[id].ok(m.f, m.st)).length >= 20);
  const files = path.join(tmp, 'osu', 'files');
  fs.mkdirSync(path.join(files, 'a', 'ab'), { recursive: true });
  process.env.OSU_REVIEWER_OSU_DIR = path.join(tmp, 'osu');
  const lib = new Library({ platform: 'linux' });
  const seen = [];
  lib.onNew = (e) => seen.push(e);
  lib.configure({});
  while (lib.scanning) await new Promise((r) => setTimeout(r, 20));
  const before = lib.replays.size;
  fs.copyFileSync(path.join(dir, 'synth.osr'), path.join(files, 'a', 'ab', 'one'));
  await lib.poll();
  await lib.poll();
  check('poll finds a new replay once', seen.length === 1 && lib.replays.size === before + 1, seen.length);
  fs.mkdirSync(path.join(files, 'c', 'cd'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'synth.osr'), path.join(files, 'c', 'cd', 'two'));
  await lib.poll();
  check('poll finds a replay in a new folder', seen.length === 2, seen.length);
  clearInterval(lib.pollTimer);
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(failed ? '\n' + failed + ' check(s) failed' : '\nall checks passed');
  process.exit(failed ? 1 : 0);
})();

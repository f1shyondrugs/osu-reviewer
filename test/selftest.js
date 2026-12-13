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

console.log(failed ? '\n' + failed + ' check(s) failed' : '\nall checks passed');
process.exit(failed ? 1 : 0);

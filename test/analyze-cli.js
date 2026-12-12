// Dev helper: node test/analyze-cli.js <dir with .osr + <md5>.osu> [--json]
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../app/parser.js');
const R = require('../app/replay.js');
const A = require('../app/analysis.js');
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.osr')).sort();
let totalDiff = 0;
for (const f of files) {
  const rep = R.parseOsr(fs.readFileSync(path.join(dir, f)));
  const mf = path.join(dir, rep.beatmapMd5 + '.osu');
  if (!fs.existsSync(mf)) {
    console.log(f, 'map missing');
    continue;
  }
  const t0 = Date.now();
  const res = A.analyze(P.parseOsu(fs.readFileSync(mf, 'utf8')), rep);
  const ms = Date.now() - t0;
  const c = res.check;
  console.log('\n== ' + f + ' | ' + res.meta.title + ' [' + res.meta.diff + '] ' + (res.meta.mods.join('') || 'NM') + ' | ' + ms + ' ms | keys ' + JSON.stringify(res.meta.keysUsed));
  console.log('  lazer', JSON.stringify(c.lazer));
  console.log('  sim  ', JSON.stringify(c.sim), 'spinners', c.spinners, 'agree', c.agreement && c.agreement.toFixed(3));
  const T = res.timing;
  console.log('  timing mean', T.mean.toFixed(1), 'UR', T.ur.toFixed(0), 'stream', T.byCat.stream.n, T.byCat.stream.mean.toFixed(1), 'jump', T.byCat.jump.n, T.byCat.jump.mean.toFixed(1));
  const Am = res.aim;
  console.log('  aim n', Am.n, 'meanAlong', Am.meanAlong.toFixed(1), 'over', Am.over, 'under', Am.under, 'corr', Am.corrected, 'bins', Am.bins.map((b) => b.label + ':' + b.n + '/' + b.over + '/' + b.along.toFixed(1)).join(' '), 'r', res.meta.radius.toFixed(1));
  console.log('  misses', JSON.stringify(res.misses), 'sliders', JSON.stringify(res.sliders));
  for (const t of res.tips) console.log('  TIP', t.icon, t.title, '|', t.text, '| ex', t.examples.length);
  totalDiff += c.lazer.miss - c.sim.miss;
}

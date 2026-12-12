// Dev helper: node test/replay-dump.js <file.osr> ...  -> header, mods, lazer stats, frame summary
'use strict';
const fs = require('fs');
const R = require('../app/replay.js');
for (const f of process.argv.slice(2)) {
  const t0 = Date.now();
  const h = R.parseOsr(fs.readFileSync(f));
  const fr = h.frames;
  let presses = 0;
  let prev = 0;
  let dtMin = 1e9;
  let dtSum = 0;
  let back = 0;
  for (let i = 0; i < fr.n; i++) {
    const k = fr.k[i] & 3;
    if (k & ~prev) presses++;
    prev = k;
    if (i) {
      const dt = fr.t[i] - fr.t[i - 1];
      if (dt < 0) back++;
      if (dt > 0 && dt < dtMin) dtMin = dt;
      dtSum += dt;
    }
  }
  console.log(f.split('/').pop(), {
    ms: Date.now() - t0, ver: h.version, md5: h.beatmapMd5, player: h.player, n300: h.n300, n100: h.n100, n50: h.n50, miss: h.nMiss,
    combo: h.maxCombo, mods: h.modNames.join(','), rate: h.rate, date: new Date(h.timestamp).toISOString(),
    frames: fr.n, first: [fr.t[0], fr.x[0], fr.y[0], fr.k[0]], last: fr.t[fr.n - 1], presses, dtMin, dtAvg: +(dtSum / fr.n).toFixed(2), back,
    keysSeen: [...new Set(fr.k)].join(','),
  });
  if (h.lazer) console.log('  lazer:', JSON.stringify({ stats: h.lazer.statistics, max: h.lazer.maximum_statistics, mods: h.lazer.mods, keys: Object.keys(h.lazer) }));
}

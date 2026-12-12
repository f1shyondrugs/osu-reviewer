// usage: node parser-test.js <file.osu> [expectedObjects expectedCombo]
const fs = require('fs');
const path = require('path');
const P = require(path.join(__dirname, '..', 'app', 'parser.js'));
const text = fs.readFileSync(process.argv[2], 'utf8');
const map = P.parseOsu(text);
const t0 = process.hrtime.bigint();
const bm = P.processBeatmap(map, {});
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
console.log('title:', map.artist, '-', map.title, '[' + map.diffName + ']', 'v' + map.version, 'mode', map.mode);
console.log('AR', map.ar, 'CS', map.cs, 'OD', map.od, 'HP', map.hp, 'SM', map.sliderMultiplier, 'TR', map.sliderTickRate, 'stackLen', map.stackLeniency);
console.log('counts:', JSON.stringify(bm.counts), 'maxCombo:', bm.maxCombo);
console.log('first:', bm.firstTime, 'last:', Math.round(bm.lastTime), 'radius:', bm.radius.toFixed(2), 'preempt:', bm.preempt, 'fadeIn:', bm.fadeIn);
console.log('stacked objects:', bm.objects.filter((o) => o.stack !== 0).length, 'process ms:', ms.toFixed(1));
const s = bm.objects.find((o) => o.kind === 'slider');
if (s) console.log('first slider: t', s.time, 'spans', s.spans, 'len', s.path.length.toFixed(1), 'dur', s.spanDuration.toFixed(1), 'ticks', s.ticks.length, 'pts', s.path.xs.length);
let bad = 0;
for (const o of bm.objects) {
  if (![o.x, o.y, o.time, o.endTime, o.endX, o.endY].every(Number.isFinite)) bad++;
  if (o.kind === 'slider' && !(o.path.xs.every(Number.isFinite) && o.path.ys.every(Number.isFinite))) bad++;
}
console.log('non-finite objects:', bad);
const expObj = parseInt(process.argv[3], 10);
const expCombo = parseInt(process.argv[4], 10);
if (expObj) console.log(bm.counts.total === expObj ? 'OBJECTS_OK' : 'OBJECTS_MISMATCH');
if (expCombo) console.log(bm.maxCombo === expCombo ? 'COMBO_OK' : 'COMBO_MISMATCH');

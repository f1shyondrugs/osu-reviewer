// Starts the real Electron app against a fake osu!lazer data folder that only contains the synthetic
// test replay + map, then checks the app's stats log: library found the replay, the reviewer opened,
// the replay was analysed and no page reported an error. Used by CI on Windows, Linux and macOS.
// usage: node test/electron-smoke.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'osu-reviewer-smoke-'));
const osuDir = path.join(tmp, 'osu');
const log = path.join(tmp, 'stats.log');

// lazer stores files as files/<h0>/<h0h1>/<sha256>
for (const f of ['synth.osr', 'synth.osu']) {
  const buf = fs.readFileSync(path.join(__dirname, 'fixtures', f));
  const h = crypto.createHash('sha256').update(buf).digest('hex');
  const dir = path.join(osuDir, 'files', h[0], h.slice(0, 2));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, h), buf);
}

const electron = require('electron'); // path to the binary when required from Node
const args = [root, '--user-data=' + path.join(tmp, 'ud'), '--show=none', '--no-tosu-start', '--analyze', '--stats=' + log, '--quit-after=15000'];
if (process.platform === 'linux') args.push('--no-sandbox');
const env = Object.assign({}, process.env, { OSU_REVIEWER_OSU_DIR: osuDir, ELECTRON_ENABLE_LOGGING: '1' });
const child = spawn(electron, args, { env, stdio: 'inherit' });
const timer = setTimeout(() => child.kill(), 45000);
child.on('exit', (code) => {
  clearTimeout(timer);
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const find = (f) => lines.find(f);
  let failed = 0;
  const check = (label, ok) => {
    console.log((ok ? 'ok   ' : 'FAIL ') + label);
    if (!ok) failed++;
  };
  check('app started (' + process.platform + ')', !!find((l) => l.ev === 'start'));
  check('library found the replay', !!find((l) => l.ev === 'library-scan' && l.replays >= 1 && l.maps >= 1));
  check('reviewer window shown', !!find((l) => l.ev === 'shown' && l.mode === 'analysis'));
  check('hub listed the replay', !!find((l) => l.ev === 'ana-stats' && l.hub && l.replays >= 1));
  check('replay analysed (3/2/0/2)', !!find((l) => l.ev === 'ana-stats' && l.loaded && l.title === 'Selftest' && l.check && l.check.sim && l.check.sim.miss === 2));
  check('no page errors', !find((l) => l.ev === 'ana-stats' && l.error));
  check('app quit cleanly (exit ' + code + ')', code === 0);
  if (failed) console.log(lines.map((l) => JSON.stringify(l)).join('\n'));
  console.log(failed ? failed + ' check(s) failed' : 'electron smoke passed');
  process.exit(failed ? 1 : 0);
});

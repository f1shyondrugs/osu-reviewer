// Linux specifics of running tosu next to the reviewer.
'use strict';
const fs = require('fs');
const path = require('path');

// On Linux tosu ignores a tosu.env next to its binary and reads $XDG_CONFIG_HOME/tosu/tosu.env;
// without one it creates its own, which opens its web dashboard on every start. The tosu we start
// gets a private config folder, so a tosu setup of the user stays untouched.
function tosuEnv(userData, base) {
  const cfg = path.join(userData, 'tosu-config');
  const file = path.join(cfg, 'tosu', 'tosu.env');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'OPEN_DASHBOARD_ON_STARTUP=false\nSERVER_IP=127.0.0.1\nSERVER_PORT=24050\n');
  }
  return Object.assign({}, base, { XDG_CONFIG_HOME: cfg });
}

const CAP_SYS_PTRACE = 1n << 19n;
function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    return '';
  }
}

// True when osu! is running but Yama (kernel.yama.ptrace_scope > 0, e.g. the Arch default) keeps
// tosu from reading its memory: the live view would wait for osu! forever.
function ptraceBlocked(proc) {
  proc = proc || '/proc';
  if (!(parseInt(read(path.join(proc, 'sys/kernel/yama/ptrace_scope')), 10) > 0)) return false;
  let osu = false;
  let pids = [];
  try {
    pids = fs.readdirSync(proc).filter((n) => /^\d+$/.test(n));
  } catch (e) {
    return false;
  }
  for (const pid of pids) {
    const comm = read(path.join(proc, pid, 'comm')).trim();
    // tosu's process name is its main thread ("MainThread"), so go by the command it was started with
    if (comm.startsWith('osu!')) osu = true;
    else if (path.basename(read(path.join(proc, pid, 'cmdline')).split('\0')[0]) === 'tosu') {
      const m = /^CapEff:\s*([0-9a-f]+)/m.exec(read(path.join(proc, pid, 'status')));
      if (m && BigInt('0x' + m[1]) & CAP_SYS_PTRACE) return false; // setcap or sudo: it can read
    }
  }
  return osu;
}

// the permanent fix, run through pkexec (graphical password prompt) or typed by hand
const ALLOW_SH = "echo kernel.yama.ptrace_scope=0 > /etc/sysctl.d/99-osu-reviewer.conf && sysctl -q -w kernel.yama.ptrace_scope=0";

module.exports = { tosuEnv, ptraceBlocked, ALLOW_SH };

// Main process: Discord Rich Presence over Discord's local IPC socket (no extra dependencies).
// Protocol: frames of [op int32 LE][length int32 LE][JSON]; op 0 handshake, 1 frame, 2 close, 3 ping, 4 pong.
// Discord allows ~5 activity updates per 20 s, so updates are coalesced (at most one every 4 s).
'use strict';
const net = require('net');
const path = require('path');

function socketPaths() {
  if (process.platform === 'win32') return Array.from({ length: 10 }, (_, i) => '\\\\?\\pipe\\discord-ipc-' + i);
  const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || process.env.TEMP || '/tmp';
  const dirs = [base, path.join(base, 'app', 'com.discordapp.Discord'), path.join(base, 'snap.discord'), path.join(base, '.flatpak', 'com.discordapp.Discord', 'xdg-run')];
  const out = [];
  for (const d of dirs) for (let i = 0; i < 10; i++) out.push(path.join(d, 'discord-ipc-' + i));
  return out;
}

class DiscordPresence {
  constructor(opts) {
    this.clientId = opts.clientId;
    this.log = opts.log || (() => {});
    this.sock = null;
    this.ready = false;
    this.buf = Buffer.alloc(0);
    this.want = null; // activity we want to show (null = clear)
    this.sentKey = '';
    this.lastSend = 0;
    this.timer = null;
    this.enabled = false;
    this.connecting = false;
  }

  setEnabled(on) {
    on = !!on && !!this.clientId;
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) this.connect();
    else this.disconnect(true);
  }

  // activity: Discord activity object, or null to clear
  set(activity) {
    this.want = activity;
    this.schedule();
  }

  schedule() {
    if (!this.enabled || this.timer) return;
    const wait = Math.max(0, 4000 - (Date.now() - this.lastSend));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  flush() {
    if (!this.enabled) return;
    if (!this.ready) {
      this.connect();
      return;
    }
    const key = JSON.stringify(this.want);
    if (key === this.sentKey) return;
    this.sentKey = key;
    this.lastSend = Date.now();
    this.send(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: this.want }, nonce: String(Date.now()) + Math.random().toString(16).slice(2) });
  }

  send(op, obj) {
    if (!this.sock) return;
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    try {
      this.sock.write(Buffer.concat([head, body]));
    } catch (e) {
      this.disconnect(false);
    }
  }

  connect() {
    if (!this.enabled || this.sock || this.connecting) return;
    this.connecting = true;
    const paths = socketPaths();
    let i = 0;
    const tryNext = () => {
      if (!this.enabled) {
        this.connecting = false;
        return;
      }
      if (i >= paths.length) {
        this.connecting = false;
        this.retryLater();
        return;
      }
      const p = paths[i++];
      const s = net.createConnection(p);
      let opened = false;
      s.once('connect', () => {
        opened = true;
        this.connecting = false;
        this.sock = s;
        this.buf = Buffer.alloc(0);
        this.send(0, { v: 1, client_id: this.clientId });
      });
      s.on('data', (d) => this.onData(d));
      s.on('error', () => {
        if (!opened) tryNext();
      });
      s.on('close', () => {
        if (opened) this.disconnect(false);
      });
    };
    tryNext();
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (this.buf.length < 8 + len) return;
      let msg = null;
      try {
        msg = JSON.parse(this.buf.subarray(8, 8 + len).toString('utf8'));
      } catch (e) {
        msg = null;
      }
      this.buf = this.buf.subarray(8 + len);
      if (op === 3) this.send(4, msg || {});
      else if (op === 2) this.disconnect(false);
      else if (msg && msg.evt === 'READY') {
        this.ready = true;
        this.sentKey = '';
        this.log('discord-ready', { user: msg.data && msg.data.user ? msg.data.user.username : '' });
        this.flush();
      } else if (msg && msg.evt === 'ERROR') this.log('discord-error', { code: msg.data && msg.data.code, msg: msg.data && msg.data.message });
    }
  }

  disconnect(clear) {
    if (this.sock) {
      try {
        if (clear && this.ready) this.send(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: null }, nonce: 'clear' + Date.now() });
        this.sock.end();
        this.sock.destroy();
      } catch (e) {
        /* ignore */
      }
    }
    this.sock = null;
    this.ready = false;
    this.connecting = false;
    this.sentKey = '';
    if (!clear) this.retryLater();
  }

  retryLater() {
    if (!this.enabled || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, 20000);
  }
}

module.exports = { DiscordPresence };

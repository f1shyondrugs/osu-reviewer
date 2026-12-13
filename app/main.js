// osu! Trainer - main process.
// Reads the running osu! through tosu (local WebSocket), forwards map + song time to the pages and
// manages the two views: a normal window (e.g. on the 2nd monitor) and a click-through overlay.
'use strict';
const { app, BrowserWindow, screen, globalShortcut, ipcMain, Tray, Menu, nativeImage, desktopCapturer, protocol, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const linux = require('./linux.js');
const { PpTracker } = require('./pp.js');
const { Library } = require('./library.js');
const { Online, SummaryStore, MediaIndex, fileResponse } = require('./online.js');
const { DiscordPresence } = require('./discord.js');
const { Practice } = require('./practice.js');

// images for the analysis pages (covers / backgrounds) come through this scheme
protocol.registerSchemesAsPrivileged([{ scheme: 'reviewer', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

// ------------------------------------------------------------------ args
const ARGS = {};
for (const a of process.argv.slice(1)) {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
  if (m) ARGS[m[1]] = m[2] === undefined ? true : m[2];
}
app.setName('osu-trainer'); // keeps the user-data folder of earlier versions
const REPO_URL = 'https://github.com/f1shyondrugs/osu-reviewer';
const SITE_URL = 'https://osu.f1shy312.com';
// Discord application of osu! Reviewer (public id, not a secret); override with OSU_REVIEWER_DISCORD_ID
const DISCORD_CLIENT_ID = process.env.OSU_REVIEWER_DISCORD_ID || '1581627842704179202';
if (typeof ARGS['user-data'] === 'string') app.setPath('userData', path.resolve(ARGS['user-data']));
// the views are almost never the focused window, so they must keep rendering in the background
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const STATS_FILE = typeof ARGS.stats === 'string' ? path.resolve(ARGS.stats) : null;
function log(ev, data) {
  if (!STATS_FILE) return;
  try {
    fs.appendFileSync(STATS_FILE, JSON.stringify(Object.assign({ t: Date.now(), ev }, data || {})) + '\n');
  } catch (e) {
    /* logging must never break the app */
  }
}

// -------------------------------------------------------------- settings
const RENDER_KEYS = {
  offsetMs: 'n', frameComp: 'b', approach: 'b', paths: 'b', cursor: 'b', numbers: 'b', hiddenPreview: 'b', viewAr: 'n',
  timeline: 'b', frame: 'b', overlayFill: 'n', overlayAlpha: 'n', calibX: 'n', calibY: 'n', calibScale: 'n', showOverlay: 'b',
};
const DEFAULT_HOTKEYS = {
  window: 'Ctrl+Alt+W',
  overlay: 'Ctrl+Alt+O',
  display: 'Ctrl+Alt+D',
  overlayDisplay: 'Ctrl+Alt+Shift+D',
  paths: 'Ctrl+Alt+P',
  hidden: 'Ctrl+Alt+I',
  offsetUp: 'Ctrl+Alt+PageUp',
  offsetDown: 'Ctrl+Alt+PageDown',
  analysis: 'Ctrl+Alt+A',
};
let settings = {
  showWindow: true,
  showOverlay: false,
  ppOverlay: false,
  ppCorner: 'ml',
  windowDisplayId: null,
  overlayDisplayId: null,
  windowBounds: null,
  tosuHost: '127.0.0.1:24050',
  startTosu: true,
  autoAnalysis: true,
  onlineInfo: true,
  analysisBounds: null,
  hotkeys: Object.assign({}, DEFAULT_HOTKEYS),
};
let settingsFile = '';
let saveTimer = null;

function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    if (s && typeof s === 'object') {
      const hk = Object.assign({}, DEFAULT_HOTKEYS, s.hotkeys && typeof s.hotkeys === 'object' ? s.hotkeys : {});
      settings = Object.assign(settings, s, { hotkeys: hk });
    }
  } catch (e) {
    /* first start or unreadable file -> defaults */
  }
  if (typeof settings.tosuHost !== 'string' || !/^[A-Za-z0-9.\-]+:\d{1,5}$/.test(settings.tosuHost)) settings.tosuHost = '127.0.0.1:24050';
}
function saveSettingsNow() {
  if (!settingsFile) return;
  try {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  } catch (e) {
    log('settings-save-failed', { msg: String(e && e.message) });
  }
}
function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSettingsNow, 400);
}
function renderSettings() {
  const o = {};
  for (const k of Object.keys(RENDER_KEYS)) if (settings[k] !== undefined) o[k] = settings[k];
  return o;
}
function applyPatch(patch) {
  if (!patch || typeof patch !== 'object') return false;
  let changed = false;
  for (const k of Object.keys(patch)) {
    const kind = RENDER_KEYS[k];
    const v = patch[k];
    if (!kind) continue;
    if (kind === 'b' && typeof v !== 'boolean') continue;
    if (kind === 'n' && !(typeof v === 'number' && isFinite(v))) continue;
    if (settings[k] !== v) {
      settings[k] = v;
      changed = true;
    }
  }
  if (changed) {
    saveSettings();
    broadcast('settings', renderSettings());
    syncWindows();
    buildTray();
  }
  return changed;
}

// --------------------------------------------------------------- windows
const wins = { window: null, overlay: null };
let quitting = false;

function broadcast(channel, payload) {
  // the reviewer window hosts the live view as a tab, so it gets the live data too
  for (const w of [wins.window, wins.overlay, anaWin]) {
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
  }
}
function toast(text) {
  broadcast('toast', text);
}
function displayList() {
  return screen.getAllDisplays().slice().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
}
function displayLabel(d, i) {
  const primary = d.id === screen.getPrimaryDisplay().id;
  return 'Monitor ' + (i + 1) + ' (' + d.size.width + '×' + d.size.height + (primary ? ', primary' : '') + ')';
}
function displayFor(kind) {
  const list = displayList();
  const primary = screen.getPrimaryDisplay();
  const id = kind === 'overlay' ? settings.overlayDisplayId : settings.windowDisplayId;
  const found = list.find((d) => d.id === id);
  if (found) return found;
  if (kind === 'overlay') return primary; // where osu! normally runs
  return list.find((d) => d.id !== primary.id) || primary; // window: prefer the 2nd monitor
}
function windowBoundsFor(d) {
  const wa = d.workArea;
  if (d.id !== screen.getPrimaryDisplay().id) return { x: wa.x, y: wa.y, width: wa.width, height: wa.height };
  const w = Math.min(1280, wa.width);
  const h = Math.min(800, wa.height);
  return { x: wa.x + Math.round((wa.width - w) / 2), y: wa.y + Math.round((wa.height - h) / 2), width: w, height: h };
}
function boundsUsable(b) {
  if (!b || ![b.x, b.y, b.width, b.height].every((v) => typeof v === 'number' && isFinite(v))) return false;
  if (b.width < 320 || b.height < 240) return false;
  return displayList().some((d) => {
    const wa = d.workArea;
    return b.x < wa.x + wa.width - 80 && b.x + b.width > wa.x + 80 && b.y < wa.y + wa.height - 80 && b.y >= wa.y - 10;
  });
}

function createWin(mode) {
  const overlay = mode === 'overlay';
  const d = displayFor(mode);
  const webPreferences = {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
  };
  let win;
  if (overlay) {
    win = new BrowserWindow({
      x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
      show: false, transparent: true, frame: false, focusable: false, skipTaskbar: true, resizable: false,
      hasShadow: false, fullscreenable: false, minimizable: false, maximizable: false, title: 'osu! Trainer Overlay',
      icon: appIcon(), webPreferences,
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    // macOS: osu! in fullscreen lives in its own Space – stay visible there too
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } else {
    const b = boundsUsable(settings.windowBounds) ? settings.windowBounds : windowBoundsFor(d);
    win = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height, minWidth: 480, minHeight: 360,
      show: false, backgroundColor: '#0a0a10', autoHideMenuBar: true, title: 'osu! Trainer', icon: appIcon(), webPreferences,
    });
    const remember = () => {
      if (win.isDestroyed() || win.isMinimized()) return;
      settings.windowBounds = win.getBounds();
      saveSettings();
    };
    win.on('resize', remember);
    win.on('move', remember);
    win.on('close', () => {
      // closing the separate live window: keep running while the reviewer or the overlay is still in use
      if (quitting) return;
      settings.showWindow = false;
      const hubOpen = anaWin && !anaWin.isDestroyed() && anaWin.isVisible();
      if (!settings.showOverlay && !hubOpen) {
        saveSettingsNow();
        setImmediate(() => app.quit());
      } else {
        saveSettings();
        buildTray();
      }
    });
  }
  wins[mode] = win;
  win.on('focus', () => log('focus', { mode, bounds: win.getBounds() }));
  win.on('closed', () => {
    if (wins[mode] === win) wins[mode] = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // never take the keyboard focus away from the game
  const reveal = () => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.showInactive();
      // Windows clamps new windows to the work area (taskbar); the overlay must cover the full display
      if (overlay) placeOverlay();
      log('shown', { mode, bounds: win.getBounds(), focused: win.isFocused(), display: d.id });
    }
  };
  win.once('ready-to-show', reveal);
  win.webContents.once('did-finish-load', () => setTimeout(reveal, 150));
  win.loadFile(path.join(__dirname, 'index.html'), { query: { mode } });
  return win;
}

function syncWindows() {
  for (const mode of ['window', 'overlay']) {
    const want = mode === 'window' ? settings.showWindow : settings.showOverlay;
    const w = wins[mode];
    if (want && !w) createWin(mode);
    else if (!want && w && !w.isDestroyed()) {
      wins[mode] = null;
      w.destroy();
    }
  }
}
function placeOverlay() {
  const w = wins.overlay;
  if (!w || w.isDestroyed()) return;
  const d = displayFor('overlay');
  w.setBounds({ x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height });
  w.setAlwaysOnTop(true, 'screen-saver');
}
function setDisplay(kind, id) {
  if (kind === 'overlay') {
    settings.overlayDisplayId = id;
    placeOverlay();
  } else {
    settings.windowDisplayId = id;
    settings.windowBounds = null;
    const w = wins.window;
    if (w && !w.isDestroyed()) w.setBounds(windowBoundsFor(displayFor('window')));
  }
  saveSettings();
  buildTray();
}
function cycleDisplay(kind) {
  const list = displayList();
  if (list.length < 2) return toast('Only one monitor connected');
  const cur = displayFor(kind);
  const i = list.findIndex((d) => d.id === cur.id);
  const next = list[(i + 1) % list.length];
  setDisplay(kind, next.id);
  toast((kind === 'overlay' ? 'Overlay: ' : 'Live window: ') + displayLabel(next, list.indexOf(next)));
}

// ------------------------------------------------------------ pp counter
// A small click-through card on the osu! monitor: the map's pp scale in song select, the run while playing.
const PP_SIZE = { width: 252, height: 152 };
const PP_CORNERS = { tl: [0, 0.12], ml: [0, 0.5], bl: [0, 0.82], tr: [1, 0.2], mr: [1, 0.5], br: [1, 0.82] };
let ppWin = null;
let ppTracker = null;
let ppLast = null;
function ppBounds() {
  const b = displayFor('overlay').bounds;
  const c = PP_CORNERS[settings.ppCorner] || PP_CORNERS.ml;
  return {
    x: Math.round(b.x + 12 + c[0] * (b.width - PP_SIZE.width - 24)),
    y: Math.round(b.y + c[1] * (b.height - PP_SIZE.height)),
    width: PP_SIZE.width,
    height: PP_SIZE.height,
  };
}
function syncPp() {
  if (!settings.ppOverlay) {
    if (ppWin && !ppWin.isDestroyed()) ppWin.destroy();
    ppWin = null;
    return;
  }
  if (!ppLast || !ppLast.active) {
    if (ppWin && !ppWin.isDestroyed() && ppWin.isVisible()) ppWin.hide();
    return;
  }
  if (!ppWin || ppWin.isDestroyed()) {
    ppWin = new BrowserWindow(Object.assign(ppBounds(), {
      show: false, transparent: true, frame: false, focusable: false, skipTaskbar: true, resizable: false,
      hasShadow: false, fullscreenable: false, minimizable: false, maximizable: false, title: 'osu! Reviewer PP', icon: appIcon(),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    }));
    ppWin.setIgnoreMouseEvents(true);
    ppWin.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') ppWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    ppWin.webContents.once('did-finish-load', () => ppLast && ppWin && !ppWin.isDestroyed() && ppWin.webContents.send('pp', ppLast));
    ppWin.loadFile(path.join(__dirname, 'pp.html'));
  }
  if (!ppWin.isVisible()) {
    ppWin.setBounds(ppBounds());
    ppWin.showInactive();
  }
  if (!ppWin.webContents.isLoading()) ppWin.webContents.send('pp', ppLast);
}
function onPp(j) {
  if (!ppTracker) ppTracker = new PpTracker({ fetchTotal: (id) => (online ? online.userPp(id) : Promise.resolve(null)) });
  ppLast = ppTracker.update(j);
  syncPp();
  return ppLast;
}
function setPp(patch) {
  if (typeof patch.ppOverlay === 'boolean') settings.ppOverlay = patch.ppOverlay;
  if (PP_CORNERS[patch.ppCorner]) {
    settings.ppCorner = patch.ppCorner;
    if (ppWin && !ppWin.isDestroyed()) ppWin.setBounds(ppBounds());
  }
  saveSettings();
  syncPp();
  buildTray();
}

// ------------------------------------------------------------ tray + icon
let iconCache = null;
function appIcon() {
  if (iconCache) return iconCache;
  const n = 32;
  const buf = Buffer.alloc(n * n * 4);
  const cov = (v) => Math.max(0, Math.min(1, v));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dist = Math.hypot(x - 15.5, y - 15.5);
      const ring = cov(14.5 - dist) * cov(dist - 9.5); // pink ring
      const dot = cov(4.5 - dist); // white centre
      const a = Math.max(ring, dot);
      const r = dot > ring ? 255 : 255;
      const g = dot > ring ? 255 : 102;
      const b = dot > ring ? 255 : 170;
      const i = (y * n + x) * 4;
      buf[i] = Math.round(b * a); // BGRA, premultiplied
      buf[i + 1] = Math.round(g * a);
      buf[i + 2] = Math.round(r * a);
      buf[i + 3] = Math.round(255 * a);
    }
  }
  iconCache = nativeImage.createFromBitmap(buf, { width: n, height: n });
  return iconCache;
}
let tray = null;
function buildTray() {
  if (!tray) return;
  const list = displayList();
  const sub = (kind) =>
    list.map((d, i) => ({
      label: displayLabel(d, i),
      type: 'radio',
      checked: displayFor(kind).id === d.id,
      click: () => setDisplay(kind, d.id),
    }));
  const hk = settings.hotkeys || {};
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open osu! Reviewer', click: () => openAnalysis(null, false, undefined, 'live') },
      { label: 'Analyse last play', accelerator: hk.analysis, click: () => openAnalysis(null, false) },
      { label: 'Show analysis after every play', type: 'checkbox', checked: settings.autoAnalysis !== false, click: () => setAutoAnalysis(settings.autoAnalysis === false) },
      { type: 'separator' },
      { label: 'Separate live window', type: 'checkbox', checked: !!settings.showWindow, accelerator: hk.window, click: () => toggleView('window') },
      { label: 'Overlay', type: 'checkbox', checked: !!settings.showOverlay, accelerator: hk.overlay, click: () => toggleView('overlay') },
      { label: 'PP counter', type: 'checkbox', checked: !!settings.ppOverlay, click: () => setPp({ ppOverlay: !settings.ppOverlay }) },
      { label: 'Live window on …', submenu: sub('window') },
      { label: 'Overlay on …', submenu: sub('overlay') },
      { type: 'separator' },
      { label: 'Paths between objects', type: 'checkbox', checked: settings.paths !== false, click: () => applyPatch({ paths: settings.paths === false }) },
      { label: 'Hidden preview', type: 'checkbox', checked: !!settings.hiddenPreview, click: () => applyPatch({ hiddenPreview: !settings.hiddenPreview }) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ])
  );
}
function toggleView(mode) {
  if (mode === 'overlay') {
    applyPatch({ showOverlay: !settings.showOverlay });
    toast(settings.showOverlay ? 'Overlay on' : 'Overlay off');
  } else {
    settings.showWindow = !settings.showWindow;
    saveSettings();
    syncWindows();
    buildTray();
  }
}

// --------------------------------------------------------------- hotkeys
function registerHotkeys() {
  const actions = {
    window: () => toggleView('window'),
    overlay: () => toggleView('overlay'),
    display: () => cycleDisplay('window'),
    overlayDisplay: () => cycleDisplay('overlay'),
    paths: () => {
      applyPatch({ paths: settings.paths === false });
      toast(settings.paths ? 'Paths on' : 'Paths off');
    },
    hidden: () => {
      applyPatch({ hiddenPreview: !settings.hiddenPreview });
      toast(settings.hiddenPreview ? 'Hidden preview on' : 'Hidden preview off');
    },
    offsetUp: () => nudgeOffset(5),
    offsetDown: () => nudgeOffset(-5),
    analysis: () => {
      if (anaWin && !anaWin.isDestroyed() && anaWin.isVisible()) anaWin.hide();
      else openAnalysis(null, true); // hotkey may be pressed in-game: never steal the focus
    },
  };
  const result = {};
  for (const k of Object.keys(actions)) {
    const acc = settings.hotkeys && settings.hotkeys[k];
    if (!acc || typeof acc !== 'string') continue;
    try {
      result[k] = globalShortcut.register(acc, actions[k]);
    } catch (e) {
      result[k] = false;
    }
  }
  log('hotkeys', result);
  return result;
}
function nudgeOffset(step) {
  const cur = typeof settings.offsetMs === 'number' ? settings.offsetMs : 0;
  const v = Math.max(-150, Math.min(150, cur + step));
  applyPatch({ offsetMs: v });
  toast('Offset ' + (v > 0 ? '+' : '') + v + ' ms');
}

// -------------------------------------------------------------- analysis
// Replays (.osr) are found on disk; the analysis page replays them against the beatmap.
let lib = null;
let anaWin = null;
let anaAuto = false; // opened automatically after a play (hidden again when the next play starts)

function createAnaWin() {
  const d = displayFor('window');
  const wa = d.workArea;
  const b = boundsUsable(settings.analysisBounds) ? settings.analysisBounds : { x: wa.x, y: wa.y, width: wa.width, height: wa.height };
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, minWidth: 900, minHeight: 600, show: false, backgroundColor: '#0a0a10',
    autoHideMenuBar: true, title: 'osu! Reviewer', icon: appIcon(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  const remember = () => {
    if (win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
    settings.analysisBounds = win.getBounds();
    saveSettings();
  };
  win.on('resize', remember);
  win.on('move', remember);
  win.on('focus', () => {
    anaAuto = false; // the user is looking at it: keep it open
    log('focus', { mode: 'analysis', bounds: win.getBounds() });
  });
  win.on('close', () => {
    // the reviewer is the main window: closing it quits unless another view is still shown
    if (!quitting && !settings.showWindow && !settings.showOverlay && !ARGS.analyze) setImmediate(() => app.quit());
  });
  win.on('closed', () => {
    if (anaWin === win) anaWin = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // test hook: --ana-slow=<seconds> stretches view/banner animations so screenshots can catch them mid-way
  if (ARGS['ana-slow']) {
    const sec = parseFloat(ARGS['ana-slow']) || 6;
    win.webContents.on('did-finish-load', () => win.webContents.insertCSS('.view.on, .view .img, .rvHero .img { transition-duration: ' + sec + 's !important; } .view.on, .view.on * { animation-duration: ' + sec + 's !important; }'));
  }
  // test hook: --ana-click='<selector>;;<selector>' clicks through the page before a screenshot
  if (typeof ARGS['ana-click'] === 'string') {
    win.webContents.once('did-finish-load', () => ARGS['ana-click'].split(';;').forEach((sel, i) =>
      setTimeout(() => !win.isDestroyed() && win.webContents.executeJavaScript('(document.querySelector(' + JSON.stringify(sel) + ') || { click() {} }).click()'), 4000 + i * 1500)));
  }
  win.loadFile(path.join(__dirname, 'analysis.html'));
  anaWin = win;
  return win;
}

// id: replay to open (null = latest); view: open the hub on that page instead of a replay
function openAnalysis(id, inactive, seek, view) {
  const target = view ? null : id || (lib && lib.latest() ? lib.latest().id : null);
  const w = anaWin && !anaWin.isDestroyed() ? anaWin : createAnaWin();
  const send = () => {
    if (!w.isDestroyed()) w.webContents.send('ana:open', { id: target, seek, view: view || null });
  };
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send);
  else send();
  anaAuto = !!inactive;
  if (!w.isVisible()) {
    if (inactive) w.showInactive();
    else w.show();
    log('shown', { mode: 'analysis', bounds: w.getBounds(), focused: w.isFocused(), replay: target });
  } else if (!inactive) {
    w.focus();
  }
}

function setAutoAnalysis(on) {
  settings.autoAnalysis = !!on;
  saveSettings();
  buildTray();
  toast(on ? 'Analysis after every play: on' : 'Analysis after every play: off');
}

let online = null;
let summaries = null;
let practice = null;
let media = null;

// keep a local copy of the background of every map you play (offline banner for unsubmitted maps)
function captureBackground(md5) {
  if (!online || online.hasBg(md5)) return;
  setTimeout(() => {
    if (tosu.bgSum !== md5) return; // map changed again meanwhile
    const req = http.get('http://' + settings.tosuHost + '/files/beatmap/background', { timeout: 5000 }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 20 * 1024 * 1024) req.destroy();
        else chunks.push(c);
      });
      res.on('end', () => {
        if (res.statusCode !== 200 || tosu.bgSum !== md5) return;
        try {
          if (online.saveBg(md5, Buffer.concat(chunks), String(res.headers['content-type'] || ''))) log('bg-saved', { md5 });
        } catch (e) {
          /* ignore */
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => {});
  }, 1500);
}

async function mapTextFor(md5) {
  if (typeof md5 !== 'string' || !/^[0-9a-f]{32}$/.test(md5)) return null;
  const t = lib ? lib.readMap(md5) : null;
  if (t) return t;
  if (tosu.last && tosu.last.checksum === md5) {
    const b = await fetchBeatmap();
    if (b.ok && b.md5 === md5) return b.text;
  }
  return null;
}

// ------------------------------------------------------------------ tosu
const tosu = { open: false, lastGood: 0, last: { connected: false }, child: null, spawns: 0, lastSpawn: 0, md5: '' };
const nowAbs = () => performance.timeOrigin + performance.now();

// tosu ships for Windows and Linux (no macOS build): look next to the app, then in the user's data dir
// packaged builds ship tosu in resources/tosu; it runs from a writable copy in the user-data folder
// (tosu writes its config and caches next to itself; AppImages and program folders are read-only)
function unpackBundledTosu(name) {
  if (!app.isPackaged || !process.resourcesPath) return;
  const src = path.join(process.resourcesPath, 'tosu');
  if (!fs.existsSync(path.join(src, name))) return;
  const dst = path.join(app.getPath('userData'), 'tosu');
  try {
    fs.mkdirSync(dst, { recursive: true });
    if (!fs.existsSync(path.join(dst, name))) fs.copyFileSync(path.join(src, name), path.join(dst, name));
    if (!fs.existsSync(path.join(dst, 'tosu.env')) && fs.existsSync(path.join(src, 'tosu.env'))) fs.copyFileSync(path.join(src, 'tosu.env'), path.join(dst, 'tosu.env'));
  } catch (e) {
    log('tosu-unpack-failed', { msg: String(e && e.message) });
  }
}
const IN_FLATPAK = !!process.env.FLATPAK_ID || fs.existsSync('/.flatpak-info');
function tosuExePath() {
  // macOS: no tosu build. Flatpak: the sandbox cannot see the osu! process – use a tosu running on the system.
  if (process.platform === 'darwin' || IN_FLATPAK) return null;
  const name = process.platform === 'win32' ? 'tosu.exe' : 'tosu';
  unpackBundledTosu(name);
  const dirs = [path.join(__dirname, '..', 'tosu'), path.join(__dirname, 'tosu'), path.join(app.getPath('userData'), 'tosu')];
  if (process.env.APPIMAGE) dirs.push(path.join(path.dirname(process.env.APPIMAGE), 'tosu'));
  for (const d of dirs) {
    const p = path.join(d, name);
    if (!fs.existsSync(p)) continue;
    if (process.platform !== 'win32') {
      try {
        fs.accessSync(p, fs.constants.X_OK);
      } catch (e) {
        try {
          fs.chmodSync(p, 0o755);
        } catch (err) {
          continue;
        }
      }
    }
    return p;
  }
  return null;
}
function maybeStartTosu() {
  if (ARGS['no-tosu-start'] || ARGS.demo || settings.startTosu === false) return;
  if (tosu.child || tosu.spawns >= 3 || Date.now() - tosu.lastSpawn < 10000) return;
  const exe = tosuExePath();
  if (!exe) return;
  // only start it when nothing answers on the tosu port
  const req = http.get('http://' + settings.tosuHost + '/json/v2', { timeout: 1500 }, (res) => {
    res.resume(); // any HTTP answer (also 500 "osu is not running") means tosu is already there
  });
  req.on('timeout', () => req.destroy());
  req.on('error', (e) => {
    if (!e || e.code !== 'ECONNREFUSED' || tosu.child) return;
    try {
      tosu.spawns++;
      tosu.lastSpawn = Date.now();
      const env = process.platform === 'linux' ? linux.tosuEnv(app.getPath('userData'), process.env) : process.env;
      const child = spawn(exe, [], { cwd: path.dirname(exe), env, windowsHide: true, stdio: 'ignore' });
      tosu.child = child;
      child.on('exit', () => {
        if (tosu.child === child) tosu.child = null;
      });
      child.on('error', () => {
        if (tosu.child === child) tosu.child = null;
      });
      log('tosu-started', { exe, pid: child.pid });
    } catch (err) {
      log('tosu-start-failed', { msg: String(err && err.message) });
    }
  });
}

function onTosuMessage(text, recv) {
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return;
  }
  const bmap = j && j.beatmap;
  const live = bmap && bmap.time && bmap.time.live;
  if (!j || j.error || typeof live !== 'number') return; // watchdog reports "osu! not running"
  const m = (j.play && j.play.mods) || {};
  tosu.lastGood = recv;
  const state = String((j.state && j.state.name) || '');
  if (state !== tosu.state) {
    // a new play starts: an automatically opened analysis makes room for the trainer again
    // a new play starts: the reviewer switches to its live tab
    if (state === 'play' && anaWin && !anaWin.isDestroyed() && anaWin.isVisible()) anaWin.webContents.send('ana:open', { view: 'live' });
    tosu.state = state;
  }
  const f = j.folders || {};
  const libKey = [j.client, f.songs, f.game].join('|');
  if (lib && libKey !== tosu.libKey) {
    tosu.libKey = libKey;
    lib.configure({ client: String(j.client || ''), songs: typeof f.songs === 'string' ? f.songs : '', game: typeof f.game === 'string' ? f.game : '' });
  }
  const sum = String(bmap.checksum || '');
  if (sum && media) media.note(sum, j);
  if (sum && sum !== tosu.bgSum) {
    tosu.bgSum = sum;
    captureBackground(sum);
  }
  const pl = j.play || {};
  tosu.p = {
    state, setId: submitted(bmap) ? +bmap.set || 0 : 0, beatmapId: submitted(bmap) ? +bmap.id || 0 : 0, title: String(bmap.title || ''), diff: String(bmap.version || ''),
    stars: bmap.stats && bmap.stats.stars ? +bmap.stats.stars.total || 0 : 0, acc: typeof pl.accuracy === 'number' ? pl.accuracy : null,
    combo: pl.combo ? pl.combo.current || 0 : 0, miss: pl.hits ? +pl.hits['0'] || 0 : 0, live, last: bmap.time.lastObject || 0,
    rate: typeof m.rate === 'number' && m.rate > 0 ? m.rate : 1, mods: String(m.name || '') === 'NM' ? '' : String(m.name || ''), failed: !!pl.failed,
    rank: pl.rank ? String(pl.rank.current || '') : '', maxCombo: pl.combo ? pl.combo.max || 0 : 0, pp: pl.pp ? +pl.pp.current || 0 : 0,
    hits: pl.hits ? [+pl.hits['300'] || 0, +pl.hits['100'] || 0, +pl.hits['50'] || 0, +pl.hits['0'] || 0] : null,
    result: j.resultsScreen && j.resultsScreen.rank ? {
      rank: String(j.resultsScreen.rank), acc: +j.resultsScreen.accuracy || 0, maxCombo: +j.resultsScreen.maxCombo || 0,
      hits: j.resultsScreen.hits ? [+j.resultsScreen.hits['300'] || 0, +j.resultsScreen.hits['100'] || 0, +j.resultsScreen.hits['50'] || 0, +j.resultsScreen.hits['0'] || 0] : null,
      pp: j.resultsScreen.pp ? +j.resultsScreen.pp.current || 0 : 0,
    } : null,
  };
  updatePresence();
  tosu.last = {
    connected: true,
    osu: true,
    live,
    recv,
    checksum: String(bmap.checksum || ''),
    title: String(bmap.title || ''),
    artist: String(bmap.artist || ''),
    diff: String(bmap.version || ''),
    state: String((j.state && j.state.name) || ''),
    client: String(j.client || ''),
    mods: { name: String(m.name || ''), array: Array.isArray(m.array) ? m.array : [], rate: typeof m.rate === 'number' && m.rate > 0 ? m.rate : 1 },
    pp: onPp(j),
  };
  broadcast('tosu', tosu.last);
}

// ------------------------------------------------------- Discord status
// a map has a page on osu.ppy.sh only when it was submitted (local / unsubmitted maps have id 0 or -1)
function submitted(bmap) {
  const st = String((bmap.status && bmap.status.name) || '').toLowerCase();
  return +bmap.set > 0 && !['notsubmitted', 'unsubmitted', 'locallymodified', 'unknown'].includes(st);
}
let discord = null;
let hubPresence = null; // what the reviewer shows: { view, title, diff, acc, miss, setId, plays, avgAcc }
const clip = (s, n = 110) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
// grade badge for the small Discord image (hosted on the website); tosu/lazer use X/XH for SS, SH for silver S
const GRADE_KEY = { X: 'x', SS: 'x', XH: 'xh', SSH: 'xh', S: 's', SH: 'sh', A: 'a', B: 'b', C: 'c', D: 'd', F: 'f' };
const GRADE_NAME = { x: 'SS', xh: 'Silver SS', s: 'S', sh: 'Silver S', a: 'A', b: 'B', c: 'C', d: 'D', f: 'F' };
// small image + hover text: the grade with the details of the play, or the logo when there is no grade
// hover text of the map cover: map, difficulty and star rating
function bigText(o) {
  return clip(o.title + (o.diff ? ' [' + o.diff + ']' : '') + (o.stars ? ' · ' + o.stars.toFixed(2) + '★' : ''), 100);
}
function gradeAssets(rank, info) {
  const k = GRADE_KEY[String(rank || '').toUpperCase()];
  if (!k) return { small_image: SITE_URL + '/icon.png', small_text: 'osu! Reviewer' };
  // Discord shows this as one short plain-text line: keep it compact, osu! style [300/100/50/miss]
  const bits = ['Rank ' + GRADE_NAME[k]];
  if (typeof info.acc === 'number') bits.push(info.acc.toFixed(2) + '%');
  if (info.hits) bits.push('[' + info.hits.join('/') + ']');
  if (info.pp) bits.push(Math.round(info.pp) + 'pp');
  return { small_image: SITE_URL + '/grades/' + k + '.png', small_text: clip(bits.join(' · '), 100) };
}
// checked once per beatmap set against its osu.ppy.sh page (cached by online.js; nothing is asked when
// online extras are off). Until the check is done there is no map button.
const mapCheck = new Map();
function mapButton(setId, beatmapId) {
  if (!(setId > 0)) return null;
  const c = mapCheck.get(setId);
  if (!c) {
    mapCheck.set(setId, { state: 'pending' });
    const done = (info) => {
      mapCheck.set(setId, info && !info.error && Array.isArray(info.beatmaps) ? { state: 'ok', ids: new Set(info.beatmaps.map((b) => b.id)) } : { state: 'bad' });
      updatePresence();
    };
    if (online) online.setInfo(setId).then(done, () => done(null));
    else mapCheck.delete(setId);
    return null;
  }
  if (c.state !== 'ok') return null;
  return { label: 'Get map', url: 'https://osu.ppy.sh/beatmapsets/' + setId + (beatmapId > 0 && c.ids.has(beatmapId) ? '#osu/' + beatmapId : '') };
}
function presenceActivity() {
  const icon = SITE_URL + '/icon.png';
  const cover = (sid) => (sid > 0 ? 'https://assets.ppy.sh/beatmaps/' + sid + '/covers/list@2x.jpg' : icon);
  // “Get osu! Reviewer” always; “Get map” only for a map that really exists on osu.ppy.sh
  const buttonsFor = (setId, beatmapId) => [{ label: 'Get osu! Reviewer', url: SITE_URL }, mapButton(setId, beatmapId)].filter(Boolean);
  const buttons = buttonsFor(0, 0);
  const map = (o) => clip(o.title + (o.diff ? ' [' + o.diff + ']' : ''));
  const p = tosu.p && tosu.last && tosu.last.osu ? tosu.p : null;
  if (p && p.state === 'play' && p.title) {
    const bits = [];
    if (p.stars) bits.push(p.stars.toFixed(2) + '★');
    if (p.mods) bits.push('+' + p.mods);
    if (p.acc !== null) bits.push(p.acc.toFixed(2) + '%');
    bits.push(p.combo + 'x');
    if (p.miss) bits.push(p.miss + ' miss');
    const left = Math.max(0, (p.last - p.live) / p.rate);
    const g = gradeAssets(p.failed ? 'F' : p.rank, { acc: p.acc, combo: p.maxCombo, hits: p.hits, pp: p.pp });
    const act = { type: 0, details: map(p), state: clip(bits.join(' · ')), assets: Object.assign({ large_image: cover(p.setId), large_text: bigText(p) }, g), buttons: buttonsFor(p.setId, p.beatmapId) };
    if (left > 0 && !p.failed) act.timestamps = { end: Math.round((Date.now() + left) / 5000) * 5000 };
    return act;
  }
  const hubOpen = anaWin && !anaWin.isDestroyed() && anaWin.isVisible() && !anaWin.isMinimized();
  if (hubOpen && hubPresence) {
    const h = hubPresence;
    if (h.view === 'replay' && h.title) {
      const bits = [];
      if (typeof h.acc === 'number') bits.push((h.acc * 100).toFixed(2) + '%');
      if (typeof h.miss === 'number') bits.push(h.miss + ' miss');
      if (h.combo) bits.push(h.combo + 'x');
      const g = gradeAssets(h.rank, { acc: typeof h.acc === 'number' ? h.acc * 100 : null, combo: h.combo, maxCombo: h.maxCombo, hits: h.hits });
      return { type: 0, details: clip('Analysing ' + map(h)), state: clip(bits.join(' · ') || 'Replay analysis'), assets: Object.assign({ large_image: cover(h.setId), large_text: bigText(h) }, g), buttons: buttonsFor(h.setId, h.beatmapId) };
    }
    const names = { progress: 'Checking their progress', practice: 'Planning practice', maps: 'Browsing maps', map: 'Looking at a map', replays: 'Browsing replays', live: 'Watching the live view' };
    const stats = [];
    if (h.plays) stats.push(h.plays + ' plays analysed');
    if (typeof h.avgAcc === 'number') stats.push('avg ' + (h.avgAcc * 100).toFixed(1) + '%');
    if (h.view === 'map' && h.title) stats.unshift(clip(h.title, 60));
    const assets = h.view === 'map' && h.setId > 0
      ? { large_image: cover(h.setId), large_text: clip(h.title || 'osu! Reviewer'), small_image: icon, small_text: 'osu! Reviewer' }
      : { large_image: icon, large_text: 'osu! Reviewer' };
    return { type: 0, details: names[h.view] || 'Reviewing plays', state: clip(stats.join(' · ') || 'osu! replay analysis'), assets, buttons: h.view === 'map' ? buttonsFor(h.setId, 0) : buttons };
  }
  if (p && p.title && p.state === 'resultScreen' && p.result) {
    const r = p.result;
    const bits = [r.acc.toFixed(2) + '%', r.maxCombo + 'x'];
    if (r.hits) bits.push(r.hits[3] + ' miss');
    if (r.pp) bits.push(Math.round(r.pp) + 'pp');
    const g = gradeAssets(r.rank, { acc: r.acc, combo: r.maxCombo, hits: r.hits, pp: r.pp });
    return { type: 0, details: clip('Result: ' + map(p)), state: clip(bits.join(' · ')), assets: Object.assign({ large_image: cover(p.setId), large_text: bigText(p) }, g), buttons: buttonsFor(p.setId, p.beatmapId) };
  }
  if (p && p.title) {
    const where = p.state === 'selectPlay' ? 'Choosing a map' : p.state === 'resultScreen' ? 'Looking at results' : 'In osu!';
    return { type: 0, details: where, state: map(p), assets: { large_image: cover(p.setId), large_text: bigText(p), small_image: icon, small_text: 'osu! Reviewer' }, buttons: buttonsFor(p.setId, p.beatmapId) };
  }
  return null;
}
function updatePresence() {
  if (!discord) return;
  discord.setEnabled(settings.discord !== false);
  if (settings.discord !== false) discord.set(presenceActivity());
}

function connectTosu() {
  if (quitting) return;
  let ws;
  let retried = false;
  const retry = () => {
    if (retried) return;
    retried = true;
    tosu.open = false;
    maybeStartTosu();
    setTimeout(connectTosu, 1500);
  };
  try {
    ws = new WebSocket('ws://' + settings.tosuHost + '/websocket/v2');
  } catch (e) {
    return retry();
  }
  ws.onopen = () => {
    tosu.open = true;
    log('tosu-connected', {});
  };
  ws.onmessage = (ev) => {
    const recv = nowAbs(); // timestamp first, parsing afterwards
    if (typeof ev.data === 'string') onTosuMessage(ev.data, recv);
  };
  ws.onerror = () => {};
  ws.onclose = retry;
}

// HTTP fallback in case this Electron build has no WebSocket in the main process
function pollTosu() {
  if (quitting) return;
  const req = http.get('http://' + settings.tosuHost + '/json/v2', { timeout: 1500 }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      tosu.open = true;
      onTosuMessage(Buffer.concat(chunks).toString('utf8'), nowAbs());
      setTimeout(pollTosu, 60);
    });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => {
    tosu.open = false;
    maybeStartTosu();
    setTimeout(pollTosu, 1500);
  });
}

// Linux: say so when the system (not a closed osu!) is why there is no live data
function ptraceHint() {
  if (process.platform !== 'linux' || IN_FLATPAK) return false;
  const now = Date.now();
  if (now - (tosu.ptraceAt || 0) > 3000) {
    tosu.ptraceAt = now;
    tosu.ptraceSeen = linux.ptraceBlocked() ? (tosu.ptraceSeen || 0) + 1 : 0;
  }
  return tosu.ptraceSeen >= 3; // tosu needs a few seconds after osu! starts
}

// "Allow live view": one password prompt, then a fresh tosu
ipcMain.handle('tosu:allow', () => new Promise((resolve) => {
  if (process.platform !== 'linux') return resolve({ ok: false });
  execFile('pkexec', ['/bin/sh', '-c', linux.ALLOW_SH], { timeout: 180000 }, (err) => {
    log('tosu-allow', { ok: !err, msg: err ? String(err.message).slice(0, 200) : '' });
    if (!err) {
      tosu.ptraceSeen = 0;
      tosu.spawns = 0;
      tosu.lastSpawn = 0;
      if (tosu.child) tosu.child.kill(); // the websocket closes and starts a new one
    }
    resolve({ ok: !err });
  });
}));

function watchdog() {
  if (ARGS['fake-pp']) {
    // test hook: the PP counter with made-up numbers
    settings.ppOverlay = true;
    const sel = ARGS['fake-pp'] === 'select';
    ppLast = { active: true, mode: sel ? 'map' : 'run', result: false, now: 187, fc: 243, h100: 7, h50: 1, miss: 2, scale: [214, 268, 297, 342], total: 4321, gain: 12 };
    return syncPp();
  }
  if (ARGS['fake-ptrace']) {
    // test hook: show the Linux ptrace help on any system
    tosu.last = { connected: true, osu: false, ptrace: true };
    return broadcast('tosu', tosu.last);
  }
  if (ARGS.demo) return;
  if (!tosu.open) {
    if (tosu.last.connected) log('tosu-lost', {});
    tosu.last = { connected: false };
    broadcast('tosu', tosu.last);
    ppLast = null;
    syncPp();
  } else if (nowAbs() - tosu.lastGood > 2500) {
    tosu.last = { connected: true, osu: false, ptrace: ptraceHint() };
    ppLast = null;
    syncPp();
    broadcast('tosu', tosu.last);
  }
}

function fetchBeatmap() {
  if (demo) return Promise.resolve({ ok: true, text: demo.text, md5: demo.md5 });
  return new Promise((resolve) => {
    const req = http.get('http://' + settings.tosuHost + '/files/beatmap/file', { timeout: 4000 }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 32 * 1024 * 1024) req.destroy(); // no beatmap file is that large
        else chunks.push(c);
      });
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve({ ok: false });
        const buf = Buffer.concat(chunks);
        resolve({ ok: true, text: buf.toString('utf8'), md5: crypto.createHash('md5').update(buf).digest('hex') });
      });
      res.on('error', () => resolve({ ok: false }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ ok: false }));
  });
}

// ------------------------------------------------- demo feed (no osu! needed)
// --demo=<file.osu> plays a local beatmap file through the normal pipeline, for testing.
let demo = null;
function startDemo() {
  const buf = fs.readFileSync(path.resolve(String(ARGS.demo)));
  const text = buf.toString('utf8');
  const meta = (k) => {
    const m = new RegExp('^' + k + ':(.*)$', 'm').exec(text);
    return m ? m[1].trim() : '';
  };
  const rate = parseFloat(ARGS['demo-rate']) > 0 ? parseFloat(ARGS['demo-rate']) : 1;
  const start = isFinite(parseFloat(ARGS['demo-start'])) ? parseFloat(ARGS['demo-start']) : 0;
  demo = { text, md5: crypto.createHash('md5').update(buf).digest('hex') };
  const t0 = nowAbs();
  setInterval(() => {
    const recv = nowAbs();
    tosu.last = {
      connected: true, osu: true, live: Math.round(start + (recv - t0) * rate), recv, checksum: demo.md5,
      title: meta('Title'), artist: meta('Artist'), diff: meta('Version'), state: 'play', client: 'demo',
      mods: { name: String(ARGS['demo-mods'] || ''), array: [], rate },
    };
    broadcast('tosu', tosu.last);
  }, 150);
}

// ----------------------------------------------------------- test helpers
async function takeShots(tag) {
  const base = path.resolve(String(ARGS.shot));
  const all = Object.assign({}, wins, { analysis: anaWin, pp: ppWin });
  for (const mode of Object.keys(all)) {
    const w = all[mode];
    if (!w || w.isDestroyed() || !w.isVisible()) continue;
    try {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(base + '-' + mode + '-' + tag + '.png', img.toPNG());
      if (ARGS['shot-screen']) {
        // what is really on that monitor (proves the view is visible there)
        const d = screen.getDisplayMatching(w.getBounds());
        const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
        const src = sources.find((s) => String(s.display_id) === String(d.id));
        if (src) fs.writeFileSync(base + '-' + mode + '-' + tag + '-screen.png', src.thumbnail.toPNG());
        log('screen-shot', { mode, found: !!src, sources: sources.map((s) => s.display_id) });
      }
      log('shot', { mode, tag, focused: w.isFocused(), visible: w.isVisible(), bounds: w.getBounds() });
    } catch (e) {
      log('shot-failed', { mode, msg: String(e && e.message) });
    }
  }
}

// ------------------------------------------------------------------- boot
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    // "osu! Reviewer.cmd" starts us with --open-hub: bring up the overview instead of the trainer window
    openAnalysis(null, false, undefined, Array.isArray(argv) && argv.includes('--open-hub') ? 'progress' : 'live');
  });
  app.on('window-all-closed', () => {
    /* keep running in the tray; quitting is explicit */
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    clearTimeout(saveTimer);
    saveSettingsNow();
    if (summaries) summaries.flush();
    if (tosu.child) {
      try {
        tosu.child.kill(); // only the tosu we started ourselves
      } catch (e) {
        /* already gone */
      }
    }
  });

  ipcMain.handle('init', (e) => {
    const mode = wins.overlay && e.sender === wins.overlay.webContents ? 'overlay' : 'window';
    setTimeout(() => {
      if (!e.sender.isDestroyed()) e.sender.send('tosu', tosu.last);
    }, 50);
    return { mode, settings: renderSettings(), hotkeys: settings.hotkeys, platform: process.platform, tosuMissing: !tosuExePath(), flatpak: IN_FLATPAK };
  });
  ipcMain.handle('beatmap', () => fetchBeatmap());
  ipcMain.on('settings', (_e, patch) => applyPatch(patch));
  ipcMain.on('stats', (_e, o) => {
    if (o && typeof o === 'object') log('stats', o);
  });
  ipcMain.handle('ana:init', () => ({
    autoAnalysis: settings.autoAnalysis !== false, onlineInfo: settings.onlineInfo !== false, hotkey: settings.hotkeys.analysis,
    ppOverlay: !!settings.ppOverlay, ppCorner: settings.ppCorner,
    testTip: ARGS['ana-tip'] !== undefined ? parseInt(ARGS['ana-tip'], 10) || 0 : null, // test hook: auto-play an example
    tour: !!ARGS['ana-tour'], // test hook: visit all views
    testOpts: !!ARGS['ana-opts'], // test hook: open the viewer settings
    discord: settings.discord !== false, discordAvailable: !!(settings.discordClientId || DISCORD_CLIENT_ID),
  }));
  ipcMain.on('ana:stats', (_e, o) => {
    if (o && typeof o === 'object') log('ana-stats', o);
  });
  ipcMain.handle('ana:list', () => ({ replays: lib ? lib.list() : [], scanning: !!(lib && lib.scanning) }));
  ipcMain.handle('ana:summaries', () => (summaries ? summaries.all() : {}));
  ipcMain.on('ana:summaries:put', (_e, list) => summaries && summaries.put(list));
  ipcMain.handle('ana:setinfo', (_e, setId) => (online ? online.setInfo(setId) : null));
  ipcMain.handle('ana:practice', async (_e, req) => {
    if (!practice || !req || !Array.isArray(req.cats)) return { ok: false };
    try {
      return await practice.build({ cats: req.cats.slice(0, 6), played: Array.isArray(req.played) ? req.played : [], installed: lib ? [...lib.maps.keys()] : [] });
    } catch (e) {
      return { ok: false, error: String(e && e.message) };
    }
  });
  ipcMain.handle('ana:practice:get', async (_e, setId) => {
    if (!practice || settings.onlineInfo === false) return { ok: false, error: 'offline' };
    try {
      const f = await practice.download(setId);
      if (!f) return { ok: false };
      const err = await shell.openPath(f); // osu! imports .osz files opened like this
      log('practice-import', { setId, err });
      if (err) {
        // no file association (common on Linux/macOS): show the file so it can be dragged into osu!
        shell.showItemInFolder(f);
        return { ok: false, error: 'no app for .osz – the file is shown in its folder, drag it into osu!' };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e && e.message) };
    }
  });
  ipcMain.handle('ana:open-url', (_e, url) => {
    if (typeof url !== 'string') return false;
    if (url !== REPO_URL && !/^https:\/\/osu\.ppy\.sh\/[A-Za-z0-9/#?=&._-]*$/.test(url)) return false;
    shell.openExternal(url);
    return true;
  });
  // star count of the GitHub repo for the header button (cached for an hour, only with online extras on)
  let repoCache = null;
  ipcMain.handle('ana:repo', async () => {
    if (settings.onlineInfo === false) return { url: REPO_URL, stars: null };
    if (repoCache && Date.now() - repoCache.at < 3600 * 1000) return repoCache.v;
    try {
      const res = await net.fetch('https://api.github.com/repos/f1shyondrugs/osu-reviewer', { headers: { 'User-Agent': 'osu-reviewer', Accept: 'application/vnd.github+json' } });
      const j = res.ok ? await res.json() : null;
      const v = { url: REPO_URL, stars: j && typeof j.stargazers_count === 'number' ? j.stargazers_count : null };
      repoCache = { at: Date.now(), v };
      return v;
    } catch (e) {
      return { url: REPO_URL, stars: null };
    }
  });
  ipcMain.handle('ana:load', async (_e, id) => {
    if (!lib || typeof id !== 'string') return { ok: false };
    const e = lib.replays.get(id);
    const osr = lib.readReplay(id);
    if (!e || !osr) return { ok: false };
    const osu = await mapTextFor(e.md5);
    log('ana-load', { id, md5: e.md5, map: !!osu, bytes: osr.length });
    return { ok: true, osr: new Uint8Array(osr), osu, md5: e.md5 };
  });
  ipcMain.handle('ana:map', (_e, md5) => mapTextFor(md5));
  ipcMain.on('ana:presence', (_e, p) => {
    if (!p || typeof p !== 'object') return;
    hubPresence = {
      view: String(p.view || ''), title: String(p.title || '').slice(0, 200), diff: String(p.diff || '').slice(0, 120), setId: +p.setId > 0 ? +p.setId : 0, beatmapId: +p.beatmapId > 0 ? +p.beatmapId : 0,
      acc: typeof p.acc === 'number' ? p.acc : null, miss: typeof p.miss === 'number' ? p.miss : null, combo: +p.combo || 0,
      rank: typeof p.rank === 'string' ? p.rank.slice(0, 3) : '', maxCombo: +p.maxCombo || 0,
      hits: Array.isArray(p.hits) && p.hits.length === 4 ? p.hits.map((v) => +v || 0) : null,
      plays: +p.plays || 0, avgAcc: typeof p.avgAcc === 'number' ? p.avgAcc : null,
    };
    updatePresence();
  });
  ipcMain.on('ana:settings', (_e, p) => {
    if (p && (typeof p.ppOverlay === 'boolean' || typeof p.ppCorner === 'string')) setPp(p);
    if (p && typeof p.discord === 'boolean') {
      settings.discord = p.discord;
      saveSettings();
      updatePresence();
    }
    if (p && typeof p.autoAnalysis === 'boolean') setAutoAnalysis(p.autoAnalysis);
    if (p && typeof p.onlineInfo === 'boolean') {
      settings.onlineInfo = p.onlineInfo;
      saveSettings();
    }
  });

  app.whenReady().then(() => {
    loadSettings();
    Menu.setApplicationMenu(null);
    lib = new Library({ log, cacheFile: path.join(app.getPath('userData'), 'library-cache.json') });
    lib.onNew = (e) => {
      if (anaWin && !anaWin.isDestroyed()) anaWin.webContents.send('ana:new', e);
      if (settings.autoAnalysis !== false && !ARGS.demo) openAnalysis(e.id, true);
    };
    lib.configure({});
    online = new Online({ dir: app.getPath('userData'), log, fetch: (u, o) => net.fetch(u, o), enabled: () => settings.onlineInfo !== false });
    summaries = new SummaryStore(path.join(app.getPath('userData'), 'summaries.json'));
    media = new MediaIndex(path.join(app.getPath('userData'), 'media.json'));
    discord = new DiscordPresence({ clientId: String(settings.discordClientId || DISCORD_CLIENT_ID), log });
    updatePresence();
    setInterval(updatePresence, 15000); // timers/visibility changes without new tosu data
    practice = new Practice({ dir: app.getPath('userData'), log, fetch: (u, o) => net.fetch(u, o), enabled: () => settings.onlineInfo !== false });
    protocol.handle('reviewer', async (req) => {
      try {
        const u = new URL(req.url);
        const seg = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
        if (u.hostname === 'media') {
          // music / background of a map: reviewer://media/<md5>/audio|bg
          const file = media && /^[0-9a-f]{32}$/.test(seg[0] || '') ? media.get(seg[0], seg[1] === 'bg' ? 'bg' : 'audio') : null;
          if (!file) return new Response('', { status: 404 });
          return fileResponse(file, req.headers.get('range'));
        }
        let buf = null;
        let type = 'image/jpeg';
        if (u.hostname === 'cover') buf = await online.cover(seg[0], seg[1] || 'cover');
        else if (u.hostname === 'bg') {
          const r = online.bg(seg[0]);
          if (r) {
            buf = r.buf;
            type = r.type;
          }
        }
        if (!buf) return new Response('', { status: 404 });
        return new Response(buf, { headers: { 'content-type': type, 'cache-control': 'max-age=86400' } });
      } catch (e) {
        return new Response('', { status: 500 });
      }
    });

    const list = displayList();
    if (typeof ARGS.show === 'string') {
      const v = ARGS.show.split(',');
      settings.showWindow = v.includes('window');
      settings.showOverlay = v.includes('overlay');
    }
    if (ARGS.display !== undefined && list[+ARGS.display]) {
      settings.windowDisplayId = list[+ARGS.display].id;
      settings.windowBounds = null;
    }
    if (ARGS['overlay-display'] !== undefined && list[+ARGS['overlay-display']]) settings.overlayDisplayId = list[+ARGS['overlay-display']].id;
    if (typeof ARGS.set === 'string') {
      for (const kv of ARGS.set.split(',')) {
        const i = kv.indexOf(':');
        if (i < 1) continue;
        const k = kv.slice(0, i);
        const v = kv.slice(i + 1);
        if (RENDER_KEYS[k] === 'b') settings[k] = v === 'true';
        else if (RENDER_KEYS[k] === 'n' && isFinite(parseFloat(v))) settings[k] = parseFloat(v);
      }
    }
    if (!settings.hubMigrated) {
      // v1.3: the live view lives in the reviewer now; the separate window becomes optional
      settings.hubMigrated = true;
      if (typeof ARGS.show !== 'string') settings.showWindow = false;
      saveSettings();
    }

    log('start', {
      electron: process.versions.electron, node: process.versions.node, hasWebSocket: typeof WebSocket === 'function',
      displays: list.map((d) => ({ id: d.id, bounds: d.bounds, scale: d.scaleFactor, primary: d.id === screen.getPrimaryDisplay().id })),
      tosuExe: tosuExePath(), demo: !!ARGS.demo,
    });

    try {
      tray = new Tray(appIcon());
      tray.setToolTip('osu! Trainer');
      tray.on('click', () => tray.popUpContextMenu());
      buildTray();
    } catch (e) {
      log('tray-failed', { msg: String(e && e.message) });
    }
    const hk = registerHotkeys();
    const failed = Object.keys(hk).filter((k) => !hk[k]);
    syncWindows();
    if (failed.length) setTimeout(() => toast('Hotkeys already in use: ' + failed.map((k) => settings.hotkeys[k]).join(', ')), 2500);

    if (ARGS.demo) startDemo();
    else if (typeof WebSocket === 'function') connectTosu();
    else pollTosu();
    setInterval(watchdog, 1000);

    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
      screen.on(ev, () => {
        placeOverlay();
        buildTray();
      });
    }

    if (!ARGS.analyze && ARGS.show !== 'none') {
      // the reviewer is the main window (live tab first, or the overview via "osu! Reviewer.cmd")
      openAnalysis(null, false, undefined, ARGS['open-hub'] ? 'progress' : 'live');
    }
    if (ARGS.analyze) {
      // test hook: --analyze[=<replay id>] [--ana-seek=<ms>] opens the analysis without focus
      const seek = parseFloat(ARGS['ana-seek']);
      const v = typeof ARGS['ana-view'] === 'string' ? ARGS['ana-view'] : null;
      const go = () => openAnalysis(typeof ARGS.analyze === 'string' ? ARGS.analyze : null, true, isFinite(seek) ? seek : undefined, v);
      const wait = () => (lib.scanning ? setTimeout(wait, 300) : go());
      setTimeout(wait, 500);
    }
    if (typeof ARGS.shot === 'string') {
      const times = String(ARGS['shot-after'] || '4000').split(',').map((s) => parseInt(s, 10)).filter((n) => n > 0);
      for (const ms of times) setTimeout(() => takeShots(String(ms)), ms);
    }
    if (parseInt(ARGS['quit-after'], 10) > 0) setTimeout(() => app.quit(), parseInt(ARGS['quit-after'], 10));
  });
}

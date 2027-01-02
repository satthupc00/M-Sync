const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, Tray, Menu, nativeImage, Notification, screen } = require('electron');
// Giữ thư mục dữ liệu từ trước khi đổi tên app, để không mất cài đặt và dữ liệu cũ (KEEP-OLD)
app.setPath('userData', require('path').join(app.getPath('appData'), 'MSync')); // KEEP-OLD
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const QRCode = require('qrcode');
const { Box } = require('./box');
const { Server, lanIps } = require('./server');

const APP_TITLE = 'M Sync';
const HEADER_H = 58;
const DAY = 24 * 60 * 60 * 1000;

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('com.mondiro.msync');

const userDir = app.getPath('userData');
const settingsFile = path.join(userDir, 'settings.json');
let settings = {};
try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch {}
settings = Object.assign({
  pcId: crypto.randomBytes(6).toString('hex'),
  saveDir: path.join(app.getPath('downloads'), 'MSync'),
  autoClean: true,
  askSave: true,   // hỏi nơi lưu mỗi lần bấm Lấy về
  closeToTray: true,
  openAtLogin: true,
  devices: [],
  bounds: null
}, settings);
let saveT;
function saveSettings() {
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { fs.mkdirSync(userDir, { recursive: true }); fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch {} }, 200);
}
saveSettings();

const box = new Box(path.join(userDir, 'box'));
const server = new Server({ box, settings, saveSettings, pcId: settings.pcId, pcName: os.hostname(), version: app.getVersion() });

let win = null, tray = null, quitting = false, wifiName = '';
const isDev = !app.isPackaged;

// ---------- trạng thái gửi cho giao diện ----------
function fullState() {
  return { ...box.snapshot(), devices: server.devices(), saveDir: settings.saveDir, net: { ips: lanIps(), port: server.port, wifi: wifiName } };
}
let pushT = null;
function pushState() {
  if (pushT) return;
  pushT = setTimeout(() => { pushT = null; if (win && !win.isDestroyed()) win.webContents.send('state', fullState()); updateTray(); }, 60);
}
box.on('change', pushState);
server.on('devices', pushState);

function toast(msg) { if (win && !win.isDestroyed()) win.webContents.send('toast', msg); }

// thông báo Windows khi điện thoại gửi đồ lên mà cửa sổ đang ẩn / không focus
let notifyBuf = [], notifyT = null;
server.on('received', (it) => {
  notifyBuf.push(it);
  clearTimeout(notifyT);
  notifyT = setTimeout(() => {
    const list = notifyBuf; notifyBuf = [];
    if (win && win.isVisible() && win.isFocused()) return;
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: 'M Sync',
      body: list.length === 1 ? `Điện thoại gửi: ${list[0].kind === 'text' ? 'đoạn chữ' : list[0].name}` : `Điện thoại gửi ${list.length} món`,
      icon: path.join(__dirname, 'build', 'icon.png')
    });
    n.on('click', showWindow);
    n.show();
  }, 800);
});
box.on('received', (it) => server.emit('received', it));
server.on('paired', (dev) => { if (win) win.webContents.send('paired', { name: dev.name }); pushState(); });

// ---------- cửa sổ ----------
function createWindow() {
  const b = settings.bounds || {};
  let opts = { width: b.width || 1120, height: b.height || 700 };
  if (b.x != null && b.y != null) {
    const vis = screen.getAllDisplays().some(d => { const a = d.workArea; return b.x >= a.x - 50 && b.y >= a.y - 50 && b.x < a.x + a.width - 100 && b.y < a.y + a.height - 100; });
    if (vis) { opts.x = b.x; opts.y = b.y; }
  }
  win = new BrowserWindow({
    ...opts, minWidth: 820, minHeight: 520,
    title: APP_TITLE, backgroundColor: '#1F2126', show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1F2126', symbolColor: '#FFFFFF', height: HEADER_H },
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  if (b.maximized) win.maximize();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  const startHidden = process.argv.includes('--hidden');
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  const remember = () => {
    if (!win || win.isDestroyed()) return;
    const max = win.isMaximized();
    settings.bounds = max ? { ...(settings.bounds || {}), maximized: true } : { ...win.getBounds(), maximized: false };
    saveSettings();
  };
  win.on('resize', remember); win.on('move', remember);
  win.on('close', (e) => {
    if (!quitting && settings.closeToTray) { e.preventDefault(); win.hide(); }
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

app.on('second-instance', showWindow);

function updateTray() {
  if (!tray) return;
  const s = box.snapshot();
  const n = s.toPC.filter(i => i.status === 'ready').length;
  tray.setToolTip(n ? `M Sync · ${n} món chờ lấy` : 'M Sync');
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 }) : icon);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Mở M Sync', click: showWindow },
    { type: 'separator' },
    { label: 'Thoát', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showWindow);
  updateTray();
}

function applyLoginItem() {
  if (isDev || process.platform !== 'win32') return;
  try { app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, args: ['--hidden'] }); } catch {}
}

// tên wifi đang dùng (chỉ để hiển thị)
function readWifi() {
  if (process.platform !== 'win32') return;
  execFile('netsh', ['wlan', 'show', 'interfaces'], { windowsHide: true, timeout: 5000 }, (err, out) => {
    if (err) return;
    const m = String(out).match(/^\s*SSID\s*:\s*(.+)$/m);
    const w = m ? m[1].trim() : '';
    if (w !== wifiName) { wifiName = w; pushState(); }
  });
}

// ---------- IPC ----------
ipcMain.handle('state', () => fullState());
ipcMain.handle('info', () => ({ version: app.getVersion(), isDev }));

ipcMain.handle('pick-files', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Chọn file gửi sang điện thoại', properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return { added: 0 };
  return addPaths(r.filePaths);
});

function addPaths(paths) {
  let added = 0, folders = 0, full = false, skipped = 0, empty = 0;
  for (const p of paths || []) {
    try {
      if (fs.statSync(p).isDirectory()) { box.addPcFolder(p); folders++; }
      else { box.addPcFile(p); added++; }
    }
    catch (e) { if (e.message === 'full') full = true; else if (e.message === 'emptydir') empty++; else skipped++; }
  }
  return { added, folders, full, skipped, empty };
}
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Chọn thư mục gửi sang điện thoại', properties: ['openDirectory', 'multiSelections'] });
  if (r.canceled) return { added: 0 };
  return addPaths(r.filePaths);
});
ipcMain.handle('add-paths', (_e, paths) => addPaths(paths));

ipcMain.handle('add-text', (_e, text) => {
  try { box.addText('toPhone', text); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
});

// Ctrl+V: ưu tiên file đã copy → ảnh → chữ
ipcMain.handle('paste', () => {
  try {
    if (process.platform === 'win32') {
      const raw = clipboard.readBuffer('FileNameW');
      if (raw && raw.length) {
        const p = raw.toString('ucs2').replace(/\0+$/, '');
        if (p && fs.existsSync(p)) return { kind: 'file', ...addPaths([p]) };
      }
    }
    const img = clipboard.readImage();
    if (img && !img.isEmpty()) {
      const d = new Date(), pad = (n) => String(n).padStart(2, '0');
      const name = `anh-dan-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
      box.addPcBuffer(name, img.toPNG());
      return { kind: 'image', added: 1 };
    }
    const t = clipboard.readText();
    if (t && t.trim()) { box.addText('toPhone', t); return { kind: 'text', added: 1 }; }
    return { kind: 'none', added: 0 };
  } catch (e) { return { kind: 'error', error: e.message, full: e.message === 'full' }; }
});

ipcMain.handle('remove', (_e, id) => box.remove(id));
ipcMain.handle('clear', (_e, dir) => (dir === 'toPC' || dir === 'toPhone') ? box.clear(dir) : 0);

function takeOne(id) {
  const it = box.get(id);
  if (!it || it.dir !== 'toPC' || it.status !== 'ready') return null;
  if (it.kind === 'text') { box.remove(id); return { kind: 'text', text: it.text }; }
  const dest = box.takeFile(id, settings.saveDir);
  return { kind: 'file', path: dest, folder: it.kind === 'folder' };
}

ipcMain.handle('take', (_e, id) => {
  try {
    const r = takeOne(id);
    if (r && r.kind === 'text') clipboard.writeText(r.text);
    return r || { error: 'notready' };
  } catch (e) { return { error: e.message }; }
});

ipcMain.handle('take-all', () => {
  const ids = box.snapshot().toPC.filter(i => i.status === 'ready').map(i => i.id);
  let files = 0; const texts = []; let error = null;
  for (const id of ids) {
    try { const r = takeOne(id); if (!r) continue; if (r.kind === 'text') texts.push(r.text); else files++; }
    catch (e) { error = e.message; }
  }
  if (texts.length) clipboard.writeText(texts.join('\n\n'));
  return { files, texts: texts.length, error };
});

ipcMain.handle('open-save-dir', () => { fs.mkdirSync(settings.saveDir, { recursive: true }); shell.openPath(settings.saveDir); });
ipcMain.handle('show-file', (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); });

ipcMain.handle('pick-save-dir', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Chọn thư mục lưu file nhận về', defaultPath: settings.saveDir, properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return settings.saveDir;
  settings.saveDir = r.filePaths[0]; saveSettings(); pushState();
  return settings.saveDir;
});

ipcMain.handle('get-settings', () => ({ askSave: settings.askSave, autoClean: settings.autoClean, closeToTray: settings.closeToTray, openAtLogin: settings.openAtLogin, saveDir: settings.saveDir }));
ipcMain.handle('set-setting', (_e, key, val) => {
  if (!['autoClean', 'closeToTray', 'openAtLogin', 'askSave'].includes(key)) return;
  settings[key] = !!val; saveSettings();
  if (key === 'openAtLogin') applyLoginItem();
  if (key === 'autoClean' && val) box.cleanup(DAY);
});

ipcMain.handle('pair-start', async () => {
  const info = server.startPairing();
  const ips = info.ips;
  const payload = `msync://pair?h=${encodeURIComponent(ips.join(','))}&p=${info.port}&c=${info.code}&id=${info.pcId}&n=${encodeURIComponent(info.name)}`;
  const qr = await QRCode.toDataURL(payload, { margin: 1, width: 320, errorCorrectionLevel: 'M', color: { dark: '#111214', light: '#FFFFFF' } });
  return { ...info, qr };
});
ipcMain.handle('pair-stop', () => server.stopPairing());
ipcMain.handle('unpair', (_e, id) => {
  settings.devices = (settings.devices || []).filter(d => d.id !== id);
  server.online.delete(id);
  saveSettings(); pushState();
});

// ---------- tự cập nhật (GitHub Releases) ----------
let updater = null, updState = { state: 'idle' }, installAfterDownload = false;
function sendUpd(s) { updState = s; if (win && !win.isDestroyed()) win.webContents.send('update', s); }
function setupUpdater() {
  if (isDev) return;
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => sendUpd({ state: 'checking' }));
  updater.on('update-available', (i) => sendUpd({ state: 'available', version: i.version }));
  updater.on('update-not-available', () => sendUpd({ state: 'latest' }));
  updater.on('download-progress', (p) => sendUpd({ state: 'downloading', version: updState.version, percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (i) => {
    sendUpd({ state: 'ready', version: i.version });
    if (installAfterDownload) setTimeout(() => { quitting = true; updater.quitAndInstall(true, true); }, 600);
  });
  updater.on('error', (e) => sendUpd({ state: 'error', message: String(e && e.message || e).slice(0, 200) }));
}
ipcMain.handle('update-check', async () => {
  if (!updater) { sendUpd({ state: 'latest', dev: true }); return updState; }
  try { await updater.checkForUpdates(); } catch (e) { sendUpd({ state: 'error', message: String(e.message || e).slice(0, 200) }); }
  return updState;
});
ipcMain.handle('update-install', async () => {
  if (!updater) return;
  installAfterDownload = true;
  if (updState.state === 'ready') { quitting = true; updater.quitAndInstall(true, true); return; }
  try { await updater.downloadUpdate(); } catch (e) { sendUpd({ state: 'error', message: String(e.message || e).slice(0, 200) }); }
});
ipcMain.handle('update-state', () => updState);

// ---------- khởi động ----------
app.whenReady().then(async () => {
  await server.start();
  createWindow();
  createTray();
  applyLoginItem();
  setupUpdater();
  readWifi(); setInterval(readWifi, 60000);
  if (settings.autoClean) box.cleanup(DAY);
  setInterval(() => { if (settings.autoClean) box.cleanup(DAY); }, 10 * 60 * 1000);
});

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!settings.closeToTray) app.quit(); });

// Mất shortcut trong Start Menu thì tạo lại khi mở app, để gõ tên trong Start là tìm ra.
// (Bộ cài không tạo lại shortcut khi cập nhật.) Chỉ chạy với bản đã cài, bỏ qua bản DEV / portable.
require('electron').app.whenReady().then(() => {
  const { app, shell } = require('electron'), fs = require('fs'), path = require('path');
  if (process.platform !== 'win32' || !app.isPackaged) return;
  try {
    const dir = path.dirname(process.execPath), name = 'M Sync.lnk';
    if (!fs.readdirSync(dir).some(f => /^uninstall .*\.exe$/i.test(f))) return;
    const menus = [app.getPath('appData'), process.env.ProgramData || 'C:\\ProgramData']
      .map(d => path.join(d, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
    const has = (d, deep) => {
      try { return fs.readdirSync(d, { withFileTypes: true }).some(e => e.isDirectory() ? deep && has(path.join(d, e.name), false) : e.name.toLowerCase() === name.toLowerCase()); } catch { return false; }
    };
    if (menus.some(d => has(d, true))) return;
    fs.mkdirSync(menus[0], { recursive: true });
    shell.writeShortcutLink(path.join(menus[0], name), 'create', { target: process.execPath, cwd: dir, appUserModelId: 'com.mondiro.msync' });
  } catch (e) { console.error('start menu shortcut:', e); }
});

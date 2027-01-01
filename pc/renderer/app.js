/* M Sync PC - giao diện */
const api = window.msync;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = { toPhone: [], toPC: [], used: 0, limit: 1024 ** 3, devices: [], saveDir: '', net: {} };
let info = { version: '' };

// ---------- tiện ích ----------
function fmtSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 ** 2) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
  if (b < 1024 ** 3) return (b / 1024 ** 2).toFixed(b < 10 * 1024 ** 2 ? 1 : 0) + ' MB';
  return (b / 1024 ** 3).toFixed(2) + ' GB';
}
function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'vừa xong';
  if (s < 3600) return Math.round(s / 60) + ' phút trước';
  if (s < 86400) return Math.round(s / 3600) + ' giờ trước';
  return Math.round(s / 86400) + ' ngày trước';
}
const EXT = {
  img: 'jpg jpeg png gif webp bmp heic heif tif tiff svg avif',
  vid: 'mp4 mov mkv avi webm m4v 3gp',
  zip: 'zip rar 7z tar gz',
  psd: 'psd ai kra clip spine skel atlas fbx blend max ma mb obj'
};
const FOLDER_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
function ftOf(it) {
  if (it.kind === 'folder') return { cls: 'dir', label: FOLDER_SVG };
  if (it.kind === 'text') return { cls: 'txt', label: /^https?:\/\/\S+$/i.test((it.text || '').trim()) ? 'LINK' : 'TXT' };
  const ext = (it.name.includes('.') ? it.name.split('.').pop() : '').toLowerCase();
  let cls = 'doc';
  for (const [k, v] of Object.entries(EXT)) if (v.split(' ').includes(ext)) cls = k;
  return { cls, label: (ext || 'FILE').toUpperCase().slice(0, 4) };
}

// ---------- toast ----------
let toastT;
function toast(msg, actionLabel, action) {
  const t = $('#toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = msg;
  b.hidden = !actionLabel;
  if (actionLabel) { b.textContent = actionLabel; b.onclick = () => { action(); t.classList.remove('show'); }; }
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), actionLabel ? 4500 : 2400);
}

// ---------- danh sách có animation vào / ra ----------
function renderList(container, items, build, emptyHtml) {
  const existing = new Map();
  for (const el of container.querySelectorAll(':scope > .item')) existing.set(el.dataset.id, el);
  const ids = new Set(items.map(i => i.id));
  for (const [id, el] of existing) {
    if (!ids.has(id) && !el.classList.contains('leaving')) {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 380);
    }
  }
  let prev = null;
  for (const it of items) {
    let el = existing.get(it.id);
    const html = build(it);
    if (!el || el.classList.contains('leaving')) {
      el = document.createElement('div');
      el.className = 'item enter'; el.dataset.id = it.id;
      el.innerHTML = html; el._html = html;
      setTimeout(() => el.classList.remove('enter'), 320);
    } else if (el._html !== html) {
      el.innerHTML = html; el._html = html;
    }
    const want = prev ? prev.nextSibling : container.querySelector(':scope > .item, :scope > .empty');
    if (want !== el) container.insertBefore(el, prev ? prev.nextSibling : container.firstChild);
    prev = el;
  }
  const emp = container.querySelector(':scope > .empty');
  if (!items.length && !emp && emptyHtml) {
    const d = document.createElement('div'); d.className = 'empty'; d.innerHTML = emptyHtml; container.appendChild(d);
  } else if (items.length && emp) emp.remove();
}

function kindTxt(it, ft) {
  if (it.kind === 'text') return ft.label === 'LINK' ? 'Link' : 'Chữ';
  if (it.kind === 'folder') return `Thư mục · ${it.files.length} file · ${fmtSize(it.size)}`;
  return fmtSize(it.size);
}
function tipOf(it) {
  if (it.kind === 'text') return it.text.slice(0, 500);
  if (it.kind === 'folder') return it.name + '\n' + it.files.slice(0, 25).map(f => '  ' + f.path).join('\n') + (it.files.length > 25 ? `\n  … và ${it.files.length - 25} file nữa` : '');
  return it.name;
}
function buildSend(it) {
  const ft = ftOf(it);
  let sub;
  if (it.status === 'sending') sub = `${kindTxt(it, ft)} · Điện thoại đang lấy… ${Math.round(it.progress * 100)}%`;
  else sub = `${kindTxt(it, ft)} · Chờ điện thoại lấy`;
  return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm" title="${esc(tipOf(it))}">${esc(it.name)}</div>
    <div class="sub num">${esc(sub)}</div>${it.status === 'sending' ? `<div class="prog"><i style="width:${(it.progress * 100).toFixed(1)}%"></i></div>` : ''}</div>
    <button class="x" data-act="remove" title="${it.status === 'sending' ? 'Hủy' : 'Xóa khỏi hộp'}"><svg><use href="#i-x"/></svg></button>`;
}

function buildRecv(it) {
  const ft = ftOf(it);
  if (it.status === 'uploading') {
    return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm">${esc(it.name)}</div>
      <div class="sub num">${kindTxt(it, ft)} · Đang nhận… ${Math.round(it.progress * 100)}%</div><div class="prog"><i style="width:${(it.progress * 100).toFixed(1)}%"></i></div></div>
      <button class="x" data-act="remove" title="Hủy"><svg><use href="#i-x"/></svg></button>`;
  }
  return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm" title="${esc(tipOf(it))}">${esc(it.name)}</div>
    <div class="sub num">${kindTxt(it, ft)} · ${ago(it.created)}</div></div>
    <button class="take" data-act="take">${it.kind === 'text' ? 'Sao chép' : 'Lấy về'}</button>`;
}

const ICON_PHONE = '<svg><use href="#i-phone"/></svg>';
function render() {
  renderList($('#sendList'), state.toPhone, buildSend, '');
  renderList($('#recvList'), state.toPC, buildRecv, '<h4>Hộp trống</h4>File và chữ điện thoại gửi lên sẽ hiện ở đây');
  $('#sendCnt').textContent = state.toPhone.length;
  $('#recvCnt').textContent = state.toPC.length;
  $('#btnTakeAll').disabled = !state.toPC.some(i => i.status === 'ready');
  document.querySelectorAll('[data-clear]').forEach(b => { const n = state[b.dataset.clear].length; b.disabled = !n; if (!n) disarm(b); });
  const mb = state.used / 1024 ** 2;
  $('#usedTxt').textContent = mb < 1 && state.used ? '< 1 MB' : Math.round(mb) + ' MB';
  $('#meter').style.width = Math.min(100, state.used / state.limit * 100) + '%';
  const sp = $('#savePath');
  const short = state.saveDir.split(/[\\/]/).slice(-2).join('\\');
  sp.textContent = short; sp.title = state.saveDir + '\n(bấm để mở thư mục)';

  // thiết bị
  const devs = state.devices || [];
  const on = devs.filter(d => d.online);
  $('#devList').innerHTML = devs.length ? devs.map(d => `<div class="dev ${d.online ? 'on' : ''}">${ICON_PHONE}<div class="meta"><b>${esc(d.name)}</b>
      <small><i></i>${d.online ? 'Đã kết nối' + (d.ip ? ' · ' + esc(d.ip) : '') : 'Chưa kết nối'}</small></div></div>`).join('')
    : '<div class="nodev">Chưa ghép điện thoại nào. Bấm nút dưới, rồi dùng app M Sync trên điện thoại quét mã QR.</div>';
  const conn = $('#conn');
  conn.classList.toggle('on', on.length > 0);
  $('#connTxt').textContent = on.length ? `${on.map(d => d.name).join(', ')} · đã kết nối` : (devs.length ? 'Điện thoại chưa kết nối' : 'Chưa ghép điện thoại');
  const dot = $('#dot');
  dot.classList.toggle('synced', on.length > 0);
  dot.title = on.length ? 'Đã kết nối với ' + on.map(d => d.name).join(', ') : 'Chưa có điện thoại kết nối';
  $('#wifiTxt').textContent = 'Wifi: ' + (state.net.wifi || 'mạng dây / không rõ');
  $('#ipTxt').textContent = (state.net.ips || []).length ? 'PC: ' + state.net.ips[0] + (state.net.port ? ':' + state.net.port : '') : 'Không có mạng';
  if (isOpen($('#mSettings'))) renderSetDevs();
}
// cập nhật "x phút trước"
setInterval(() => renderList($('#recvList'), state.toPC, buildRecv, '<h4>Hộp trống</h4>File và chữ điện thoại gửi lên sẽ hiện ở đây'), 30000);

// ---------- thao tác ----------
async function addResult(r) {
  if (!r) return;
  if (r.full) toast('Hộp tạm chỉ chứa tối đa 1 GB. Xóa bớt hoặc chờ điện thoại lấy.');
  else if (r.added || r.folders) {
    const parts = []; if (r.folders) parts.push(`${r.folders} thư mục`); if (r.added) parts.push(`${r.added} file`);
    toast('Đã cho ' + parts.join(' + ') + ' vào hộp');
  }
  else if (r.empty) toast('Thư mục trống, không có file nào để gửi');
  else if (r.skipped) toast('Không đọc được file / thư mục này');
}

$('#sendList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  api.remove(b.closest('.item').dataset.id);
});
$('#recvList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.closest('.item').dataset.id;
  if (b.dataset.act === 'remove') return api.remove(id);
  const it = state.toPC.find(i => i.id === id);
  if (it && it.kind !== 'text' && !(await askWhere(it.kind === 'folder' ? `Thư mục "${it.name}"` : `"${it.name}"`))) return;
  b.disabled = true;
  const r = await api.take(id);
  if (r && r.kind === 'text') toast('Đã sao chép · đã xóa khỏi hộp');
  else if (r && r.kind === 'file' && r.folder) toast('Đã lưu thư mục vào ' + state.saveDir.split(/[\\/]/).pop() + ' · đã xóa khỏi hộp', 'Mở thư mục', () => api.showFile(r.path));
  else if (r && r.kind === 'file') toast('Đã lưu vào ' + state.saveDir.split(/[\\/]/).pop() + ' · đã xóa khỏi hộp', 'Xem file', () => api.showFile(r.path));
  else { b.disabled = false; toast('Không lấy được file: ' + ((r && r.error) || 'lỗi')); }
});
// Xóa tất cả: bấm lần 1 để hỏi lại, bấm lần 2 (trong 3 giây) mới xóa
function disarm(b) { if (!b.classList.contains('armed')) return; b.classList.remove('armed'); b.querySelector('.t').textContent = 'Xóa tất cả'; clearTimeout(b._t); }
document.querySelectorAll('[data-clear]').forEach(b => b.onclick = async () => {
  if (!b.classList.contains('armed')) {
    b.classList.add('armed');
    b.querySelector('.t').textContent = `Xóa ${state[b.dataset.clear].length} món?`;
    b._t = setTimeout(() => disarm(b), 3000);
    return;
  }
  disarm(b);
  const n = await api.clear(b.dataset.clear);
  if (n) toast(`Đã xóa ${n} món khỏi hộp`);
});

$('#btnTakeAll').onclick = async () => {
  const nFiles = state.toPC.filter(i => i.status === 'ready' && i.kind !== 'text').length;
  if (nFiles && !(await askWhere(`${nFiles} file / thư mục`))) return;
  const r = await api.takeAll();
  const parts = [];
  if (r.files) parts.push(`${r.files} file`);
  if (r.texts) parts.push(`${r.texts} đoạn chữ (đã sao chép)`);
  if (parts.length) toast('Đã lấy ' + parts.join(' + ') + ' · hộp đã dọn', r.files ? 'Mở thư mục' : null, () => api.openSaveDir());
  if (r.error) toast('Có file không lấy được: ' + r.error);
};
$('#btnPick').onclick = async () => addResult(await api.pickFiles());
$('#btnPickDir').onclick = async () => addResult(await api.pickFolder());
async function doPaste() {
  const r = await api.paste();
  if (r.kind === 'none') toast('Clipboard đang trống');
  else if (r.kind === 'text') toast('Đã gửi chữ vào hộp');
  else if (r.kind === 'image') toast('Đã gửi ảnh vào hộp');
  else if (r.kind === 'file') addResult(r);
  else toast(r.full ? 'Hộp tạm chỉ chứa tối đa 1 GB' : 'Không dán được');
}
$('#btnPaste').onclick = doPaste;
$('#savePath').onclick = () => api.openSaveDir();
$('#btnFolder').onclick = async () => { await api.pickSaveDir(); };
$('#btnPair').onclick = openPair;

// ---------- kéo thả ----------
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropAll').classList.add('on'); $('#drop').classList.add('over'); });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) { $('#dropAll').classList.remove('on'); $('#drop').classList.remove('over'); } });
window.addEventListener('drop', async (e) => {
  e.preventDefault(); dragDepth = 0;
  $('#dropAll').classList.remove('on'); $('#drop').classList.remove('over');
  const paths = [...(e.dataTransfer?.files || [])].map(f => api.pathForFile(f)).filter(Boolean);
  if (paths.length) addResult(await api.addPaths(paths));
  else {
    const t = e.dataTransfer?.getData('text/plain');
    if (t) { await api.addText(t); toast('Đã gửi chữ vào hộp'); }
  }
});

// ---------- phím tắt ----------
window.addEventListener('keydown', (e) => {
  const inInput = /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '') && document.activeElement.type !== 'checkbox';
  if (e.key === 'Escape') { $('#toast').classList.remove('show'); const m = [...document.querySelectorAll('.scrim')].reverse().find(isOpen); if (m) closeModal(m); return; }
  if (!e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if (k === 'v' && !inInput && !e.shiftKey) { e.preventDefault(); doPaste(); }
  else if (k === 'v' && e.shiftKey) { e.preventDefault(); doPaste(); }
  else if (k === 'o' && e.shiftKey) { e.preventDefault(); $('#btnPickDir').click(); }
  else if (k === 'o') { e.preventDefault(); $('#btnPick').click(); }
  else if (k === 's' && e.shiftKey) { e.preventDefault(); $('#btnTakeAll').click(); }
  else if (k === ',') { e.preventDefault(); openSettings(); }
});

// ---------- modal ----------
const isOpen = (m) => m.classList.contains('open');
function openModal(m) { m.classList.add('open'); const f = m.querySelector('button,input'); f && f.focus({ preventScroll: true }); }
function closeModal(m) { if (!isOpen(m)) return; if (m.id === 'mSave') return finishSave(false); m.classList.remove('open'); if (m.id === 'mPair') api.pairStop(); }
document.querySelectorAll('.scrim').forEach(m => {
  m.addEventListener('mousedown', (e) => { if (e.target === m) closeModal(m); });
  m.querySelector('[data-close]').onclick = () => closeModal(m);
});

async function openPair() {
  const body = $('#pairBody');
  body.innerHTML = '<div class="waiting"><i></i>Đang tạo mã…</div>';
  openModal($('#mPair'));
  const p = await api.pairStart();
  const ips = p.ips.length ? p.ips : ['(không tìm thấy mạng)'];
  body.innerHTML = `
    <div class="qrbox"><img src="${p.qr}" alt="Mã QR ghép điện thoại">
      <ol class="steps"><li>Mở app <b>M Sync</b> trên điện thoại</li><li>Bấm <b>Quét mã QR</b> và hướng camera vào mã này</li><li>Xong! Lần sau 2 máy tự tìm thấy nhau</li></ol></div>
    <div><div class="muted" style="font-size:12px;margin-bottom:2px">Hoặc nhập tay trên điện thoại:</div>
      <div class="row"><span class="code">${p.code}</span><span class="addr num">${esc(ips[0])}${p.port !== 47800 ? ':' + p.port : ''}</span></div>
      ${ips.length > 1 ? `<div class="addr">Địa chỉ khác: ${ips.slice(1).map(esc).join(', ')}</div>` : ''}</div>
    <div class="waiting"><i></i>Đang chờ điện thoại… Mã dùng được trong 10 phút</div>`;
}
api.onPaired((d) => {
  if (!isOpen($('#mPair'))) { toast('Đã ghép ' + d.name); return; }
  $('#pairBody').innerHTML = `<div class="okmsg"><div class="big"><svg><use href="#i-check"/></svg></div><b style="font-size:15px">Đã ghép ${esc(d.name)}</b><span class="muted">Giờ có thể gửi file qua lại rồi</span></div>`;
  setTimeout(() => closeModal($('#mPair')), 1800);
});

function renderSetDevs() {
  const devs = state.devices || [];
  $('#setDevs').innerHTML = devs.length ? devs.map(d => `<div class="setrow"><span>${esc(d.name)} <small>${d.online ? 'Đã kết nối' : 'Chưa kết nối'}</small></span>
    <button class="btn" data-unpair="${esc(d.id)}">Bỏ ghép</button></div>`).join('') : '<div class="muted" style="font-size:12px">Chưa có thiết bị nào</div>';
}
$('#setDevs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-unpair]'); if (!b) return;
  if (b.dataset.confirm) { api.unpair(b.dataset.unpair); toast('Đã bỏ ghép'); }
  else { b.dataset.confirm = '1'; b.textContent = 'Bấm lần nữa để bỏ'; b.style.borderColor = 'var(--red)'; }
});

async function openSettings() {
  const s = await api.getSettings();
  $('#swLogin').checked = s.openAtLogin; $('#swTray').checked = s.closeToTray; $('#swClean2').checked = s.autoClean; $('#swAsk').checked = s.askSave;
  $('#verTxt').textContent = 'v' + info.version;
  renderSetDevs();
  openModal($('#mSettings'));
}
$('#btnSettings').onclick = openSettings;
$('#swLogin').onchange = (e) => api.setSetting('openAtLogin', e.target.checked);
$('#swTray').onchange = (e) => api.setSetting('closeToTray', e.target.checked);
$('#swAsk').onchange = (e) => api.setSetting('askSave', e.target.checked);

// ---------- hỏi nơi lưu khi bấm Lấy về ----------
// trả về true = lưu, false = hủy. Không hỏi nếu người dùng đã chọn "Không hỏi nữa".
let saveResolve = null;
async function askWhere(what) {
  const s = await api.getSettings();
  if (!s.askSave) return true;
  $('#saveWhat').textContent = `Lưu ${what} vào:`;
  $('#saveDirTxt').textContent = '\u200E' + s.saveDir + '\u200E'; $('#saveDirTxt').title = s.saveDir;
  $('#saveNoAsk').checked = false;
  openModal($('#mSave'));
  $('#saveGo').focus();
  return new Promise(res => { saveResolve = res; });
}
function finishSave(ok) {
  if (!saveResolve) return;
  const r = saveResolve; saveResolve = null;
  if (ok && $('#saveNoAsk').checked) { api.setSetting('askSave', false); toast('Lần sau sẽ tự lưu vào thư mục này'); }
  $('#mSave').classList.remove('open');
  r(ok);
}
$('#saveGo').onclick = () => finishSave(true);
$('#mSave [data-close2]').onclick = () => finishSave(false);
$('#saveChange').onclick = async () => {
  const d = await api.pickSaveDir();
  $('#saveDirTxt').textContent = '\u200E' + d + '\u200E'; $('#saveDirTxt').title = d;
};
function syncClean(v) { $('#swClean').checked = v; $('#swClean2').checked = v; api.setSetting('autoClean', v); }
$('#swClean').onchange = (e) => syncClean(e.target.checked);
$('#swClean2').onchange = (e) => syncClean(e.target.checked);


// ---------- cập nhật ----------
let lastUpd = { state: 'idle' }, manualCheck = false;
function renderUpd(u) {
  lastUpd = u;
  const b = $('#btnUpd'), pill = $('#updPill');
  b.classList.remove('checking', 'latest-ok', 'avail', 'err');
  $('#latestBadge').hidden = u.state !== 'latest';
  pill.hidden = !['available', 'downloading', 'ready'].includes(u.state);
  switch (u.state) {
    case 'checking': b.classList.add('checking'); b.title = 'Kiểm tra cập nhật · Đang kiểm tra…'; break;
    case 'latest': b.classList.add('latest-ok'); b.title = 'Kiểm tra cập nhật · Đã là bản mới nhất'; if (manualCheck) toast('Đang dùng bản mới nhất'); break;
    case 'available': b.classList.add('avail'); b.title = `Kiểm tra cập nhật · Có bản mới v${u.version}`; pill.textContent = `Có bản mới v${u.version} · Cập nhật`; pill.disabled = false; break;
    case 'downloading': b.classList.add('checking'); pill.textContent = `Đang tải bản mới… ${u.percent || 0}%`; pill.disabled = true; break;
    case 'ready': pill.textContent = 'Cài bản mới và mở lại'; pill.disabled = false; break;
    case 'error': b.classList.add('err'); b.title = 'Kiểm tra cập nhật · Không kiểm tra được'; if (manualCheck) toast('Không kiểm tra được bản cập nhật. Thử lại sau.'); break;
  }
  if (u.state !== 'checking') manualCheck = false;
}
api.onUpdate(renderUpd);
const checkUpd = () => { manualCheck = true; api.updateCheck(); };
$('#btnUpd').onclick = checkUpd;
$('#btnUpd2').onclick = checkUpd;
$('#updPill').onclick = () => api.updateInstall();

// ---------- khởi động ----------
api.onState((s) => { state = s; render(); });
api.onToast((m) => toast(m));
(async () => {
  info = await api.info();
  state = await api.state(); render();
  const s = await api.getSettings(); $('#swClean').checked = s.autoClean;
  const u = await api.updateState(); if (u && u.state !== 'idle') renderUpd(u);
  if (info.isDev) renderUpd({ state: 'latest' });
})();

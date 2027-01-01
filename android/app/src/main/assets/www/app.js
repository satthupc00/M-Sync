/* M Sync Android - giao diện (chạy trong WebView, nói chuyện với Kotlin qua window.MSyncNative) */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const N = window.MSyncNative || makeMock();

let conn = { status: 'unpaired', pcName: '', host: '' };
let box = { toPhone: [], toPC: [], used: 0, limit: 1024 ** 3 };
let local = { uploads: [], downloads: {} };
let upd = { state: 'idle' };
let version = '';
let save = { name: 'Download/MSync', ask: true, custom: false };
let manualCheck = false;

function fmtSize(b) {
  if (b < 0) return '';
  if (b < 1024) return b + ' B';
  if (b < 1024 ** 2) return (b / 1024).toFixed(b < 10240 ? 1 : 0) + ' KB';
  if (b < 1024 ** 3) return (b / 1024 ** 2).toFixed(b < 10 * 1024 ** 2 ? 1 : 0) + ' MB';
  return (b / 1024 ** 3).toFixed(2) + ' GB';
}
const EXT = {
  img: 'jpg jpeg png gif webp bmp heic heif tif tiff svg avif',
  vid: 'mp4 mov mkv avi webm m4v 3gp',
  zip: 'zip rar 7z tar gz',
  psd: 'psd ai kra clip spine skel atlas fbx blend max ma mb obj'
};
const FOLDER_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
function ftOf(kind, name, text) {
  if (kind === 'folder') return { cls: 'dir', label: FOLDER_SVG };
  if (kind === 'text') return { cls: 'txt', label: /^https?:\/\/\S+$/i.test((text || name || '').trim()) ? 'LINK' : 'TXT' };
  const ext = (name.includes('.') ? name.split('.').pop() : '').toLowerCase();
  let cls = 'doc';
  for (const [k, v] of Object.entries(EXT)) if (v.split(' ').includes(ext)) cls = k;
  return { cls, label: (ext || 'FILE').toUpperCase().slice(0, 4) };
}

// ---------- toast ----------
let toastT;
function toast(msg, label, fn) {
  const t = $('#toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = msg;
  b.hidden = !label;
  if (label) { b.textContent = label; b.onclick = () => { fn(); t.classList.remove('show'); }; }
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), label ? 4500 : 2600);
}

// ---------- danh sách ----------
function renderList(container, items, build, emptyHtml) {
  const existing = new Map();
  for (const el of container.querySelectorAll(':scope > .item')) existing.set(el.dataset.id, el);
  const ids = new Set(items.map(i => i.id));
  for (const [id, el] of existing) if (!ids.has(id) && !el.classList.contains('leaving')) { el.classList.add('leaving'); setTimeout(() => el.remove(), 380); }
  let prev = null;
  for (const it of items) {
    let el = existing.get(it.id);
    const html = build(it);
    if (!el || el.classList.contains('leaving')) {
      el = document.createElement('div'); el.className = 'item enter'; el.dataset.id = it.id;
      el.innerHTML = html; el._html = html;
      setTimeout(() => el.classList.remove('enter'), 320);
    } else if (el._html !== html) { el.innerHTML = html; el._html = html; }
    const ref = prev ? prev.nextSibling : container.firstChild;
    if (ref !== el) container.insertBefore(el, ref);
    prev = el;
  }
  const emp = container.querySelector(':scope > .empty');
  if (!items.length && !emp) { const d = document.createElement('div'); d.className = 'empty'; d.innerHTML = emptyHtml; container.appendChild(d); }
  else if (items.length && emp) emp.remove();
}

const X = '<svg><use href="#i-x"/></svg>';
const CHEV = '<svg class="chev"><use href="#i-chev"/></svg>';
function folderTxt(it) { return `Thư mục · ${(it.files || []).length || it.count || 0} file · ${fmtSize(it.size)}`; }
// phần bấm được để mở thư mục: icon + tên + mũi tên
function openPart(ft, it, sub, bar) {
  return `<button class="open" data-act="open"><div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm">${esc(it.name)}</div><div class="sub num">${esc(sub)}</div>${bar || ''}</div>${CHEV}</button>`;
}
function buildGet(it) {
  const ft = ftOf(it.kind, it.name, it.text);
  const dl = local.downloads[it.id];
  if (it.kind === 'folder') {
    let sub = folderTxt(it), bar = '', right = `<button class="take" data-act="take">Lấy về</button>`;
    if (dl != null) {
      sub = dl < 0 ? 'Thư mục · Chờ tải…' : `Thư mục · Đang tải ${Math.round(dl * 100)}%`;
      bar = `<div class="prog"><i style="width:${(Math.max(0, dl) * 100).toFixed(1)}%"></i></div>`;
      right = `<button class="x" data-act="canceldl" aria-label="Hủy">${X}</button>`;
    }
    return openPart(ft, it, sub, bar) + right;
  }
  let sub = it.kind === 'text' ? (ft.label === 'LINK' ? 'Link' : 'Chữ') + ' · từ PC' : fmtSize(it.size) + ' · từ PC';
  let right = `<button class="take" data-act="take">${it.kind === 'text' ? 'Sao chép' : 'Lấy về'}</button>`;
  let bar = '';
  if (dl != null) {
    sub = dl < 0 ? `${fmtSize(it.size)} · Chờ tải…` : `${fmtSize(it.size)} · Đang tải ${Math.round(dl * 100)}%`;
    bar = `<div class="prog"><i style="width:${(Math.max(0, dl) * 100).toFixed(1)}%"></i></div>`;
    right = `<button class="x" data-act="canceldl" aria-label="Hủy">${X}</button>`;
  } else if (it.status === 'sending') {
    sub = `${fmtSize(it.size)} · Máy khác đang lấy…`;
  }
  return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm">${esc(it.name)}</div><div class="sub num">${esc(sub)}</div>${bar}</div>${right}`;
}
function buildPut(it) {
  const ft = ftOf(it.kind, it.name, it.text);
  if (it._local) {
    const what = it.kind === 'text' ? 'Chữ' : it.kind === 'folder' ? `Thư mục · ${it.count} file · ${fmtSize(it.size)}` : fmtSize(it.size);
    const sub = it.status === 'queued' ? `${what} · Chờ gửi` : `${what} · Đang gửi ${Math.round(it.progress * 100)}%`;
    return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm">${esc(it.name)}</div><div class="sub num">${esc(sub)}</div>
      <div class="prog"><i style="width:${(it.progress * 100).toFixed(1)}%"></i></div></div><button class="x" data-act="cancelup" aria-label="Hủy">${X}</button>`;
  }
  if (it.kind === 'folder') return openPart(ft, it, folderTxt(it) + ' · Chờ PC lấy') + `<button class="x" data-act="remove" aria-label="Xóa">${X}</button>`;
  const kind = it.kind === 'text' ? (ft.label === 'LINK' ? 'Link' : 'Chữ') : fmtSize(it.size);
  return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm">${esc(it.name)}</div><div class="sub num">${kind} · Chờ PC lấy</div></div>
    <button class="x" data-act="remove" aria-label="Xóa">${X}</button>`;
}

function render() {
  const paired = conn.status !== 'unpaired';
  $('#pairScreen').hidden = paired;
  $('#mainScreen').hidden = !paired;
  const dot = $('#dot');
  dot.className = 'syncdot ' + ({ connected: 'synced', searching: 'pending', error: 'error' }[conn.status] || '');
  dot.title = ({ connected: 'Đã kết nối ' + conn.pcName, searching: 'Đang tìm PC…', unpaired: 'Chưa ghép PC' }[conn.status] || '');
  if (!paired) return;

  $('#pcName').textContent = conn.pcName || 'PC';
  const pill = $('#pcPill');
  if (conn.status === 'connected') {
    pill.className = 'pill on'; pill.textContent = 'Đã kết nối';
    const mb = Math.round(box.used / 1024 ** 2);
    $('#pcSub').textContent = `${conn.host} · Hộp tạm ${mb} MB / 1 GB`;
  } else {
    pill.className = 'pill wait'; pill.textContent = 'Đang tìm';
    const names = (conn.pcs || []).map(p => p.name);
    $('#pcName').textContent = names.length > 1 ? 'Đang tìm PC…' : (conn.pcName || 'PC');
    $('#pcSub').textContent = names.length > 1 ? names.join(', ') + ' · mở M Sync trên PC' : 'Mở M Sync trên PC, 2 máy cùng wifi';
  }

  const get = box.toPhone;
  const put = [...local.uploads.map(u => ({ ...u, _local: true })), ...box.toPC.filter(i => i.status === 'ready')];
  renderList($('#listGet'), get, buildGet, '<h4>Chưa có gì để lấy</h4>File và chữ PC gửi sang sẽ hiện ở đây');
  renderList($('#listPut'), put, buildPut, '<h4>Chưa gửi gì</h4>Chọn file, dán chữ, hoặc bấm Chia sẻ → M Sync trong app khác');
  $('#tabGet').textContent = `Lấy về (${get.length})`;
  $('#tabPut').textContent = `Gửi lên PC (${put.length})`;
  $('#cntGet').textContent = get.length; $('#cntPut').textContent = put.length;
  for (const b of document.querySelectorAll('[data-clear]')) {
    const n = b.dataset.clear === 'toPhone' ? get.length : put.length;
    b.hidden = !n; if (!n) disarm(b);
  }
  renderBrowser();
  $('#btnTakeAll').disabled = !get.some(i => local.downloads[i.id] == null) || conn.status !== 'connected';
}

// ---------- duyệt bên trong thư mục ----------
let br = null; // { id, list: 'get' | 'put', prefix: 'a/b/' }
function brItem() {
  if (!br) return null;
  return (br.list === 'get' ? box.toPhone : box.toPC).find(i => i.id === br.id && i.kind === 'folder') || null;
}
function openBrowser(id, list) {
  br = { id, list, prefix: '' };
  $('#browser').classList.add('open'); $('#browser').setAttribute('aria-hidden', 'false');
  $('#brList').innerHTML = '';
  renderBrowser();
}
function closeBrowser() {
  br = null;
  $('#browser').classList.remove('open'); $('#browser').setAttribute('aria-hidden', 'true');
}
function browserUp() {
  if (!br) return;
  if (!br.prefix) { closeBrowser(); return; }
  br.prefix = br.prefix.replace(/[^/]+\/$/, '');
  $('#brList').innerHTML = '';
  renderBrowser();
}
// các file nằm dưới thư mục con đang xem
function filesUnder(it, prefix) { return (it.files || []).filter(f => f.path.startsWith(prefix)); }
function renderBrowser() {
  if (!br) return;
  const it = brItem();
  if (!it) { closeBrowser(); return; }
  const under = filesUnder(it, br.prefix);
  if (!under.length && br.prefix) { br.prefix = ''; return renderBrowser(); }
  const dirs = new Map(), files = [];
  for (const f of under) {
    const rest = f.path.slice(br.prefix.length);
    const i = rest.indexOf('/');
    if (i < 0) files.push({ ...f, name: rest });
    else {
      const d = rest.slice(0, i), o = dirs.get(d) || { count: 0, size: 0 };
      o.count++; o.size += f.size; dirs.set(d, o);
    }
  }
  const dl = local.downloads[it.id];
  const busy = dl != null;
  const canTake = br.list === 'get';
  const rows = [
    ...[...dirs.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, o]) => ({ id: 'd:' + name, dir: true, name, count: o.count, size: o.size })),
    ...files.sort((a, b) => a.name.localeCompare(b.name)).map(f => ({ id: 'f:' + f.path, path: f.path, name: f.name, size: f.size }))
  ];
  renderList($('#brList'), rows, (r) => {
    if (r.dir) return `<button class="open" data-dir="${esc(r.name)}"><div class="ft dir">${FOLDER_SVG}</div><div class="meta"><div class="nm">${esc(r.name)}</div><div class="sub num">${r.count} file · ${fmtSize(r.size)}</div></div>${CHEV}</button>`;
    const ft = ftOf('file', r.name);
    return `<div class="ft ${ft.cls}">${ft.label}</div><div class="meta"><div class="nm">${esc(r.name)}</div><div class="sub num">${fmtSize(r.size)}</div></div>` +
      (canTake ? `<button class="take" data-file="${esc(r.path)}" ${busy ? 'disabled' : ''}>Lấy về</button>` : '');
  }, '<h4>Thư mục trống</h4>');
  $('#brTitle').textContent = br.prefix ? br.prefix.slice(0, -1).split('/').pop() : it.name;
  $('#brPath').textContent = (it.name + '/' + br.prefix).replace(/\/$/, '').split('/').join(' › ') + ` · ${under.length} file · ${fmtSize(under.reduce((a, f) => a + f.size, 0))}`;
  $('#brBottom').hidden = !canTake;
  $('#brTakeAll').disabled = busy || conn.status !== 'connected';
  $('#brTakeTxt').textContent = br.prefix ? `Lấy thư mục con này (${under.length} file)` : `Lấy cả thư mục (${under.length} file)`;
  $('#brProg').hidden = !busy;
  if (busy) {
    $('#brProgTxt').textContent = dl < 0 ? 'Chờ tải…' : `Đang tải ${Math.round(dl * 100)}%`;
    $('#brProgBar').style.width = (Math.max(0, dl) * 100).toFixed(1) + '%';
  }
}
$('#brBack').onclick = browserUp;
$('#brList').addEventListener('click', (e) => {
  const d = e.target.closest('[data-dir]');
  if (d && br) { br.prefix += d.dataset.dir + '/'; $('#brList').innerHTML = ''; renderBrowser(); return; }
  const f = e.target.closest('[data-file]');
  if (f && br) { const id = br.id, p = f.dataset.file; askWhere(`"${p.split('/').pop()}"`, () => { local.downloads[id] = -1; N.takeFolder(id, JSON.stringify([p])); render(); }); }
});
$('#brTakeAll').onclick = () => {
  const it = brItem(); if (!it) return;
  const paths = filesUnder(it, br.prefix).map(f => f.path);
  askWhere(`${paths.length} file trong "${br.prefix ? br.prefix.slice(0, -1).split('/').pop() : it.name}"`, () => {
    local.downloads[it.id] = -1; N.takeFolder(it.id, JSON.stringify(paths)); render();
  });
};
$('#brCancel').onclick = () => { if (br) N.cancelDownload(br.id); };

// ---------- tab ----------
function setTab(p) {
  const seg = $('#seg');
  seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.p === p));
  seg.classList.toggle('right', p === 'put');
  document.querySelectorAll('.pane').forEach(x => x.classList.toggle('on', x.dataset.pane === p));
}
$('#seg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.p); });

// ---------- thao tác ----------
$('#listGet').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.closest('.item').dataset.id;
  if (b.dataset.act === 'open') { openBrowser(id, 'get'); return; }
  if (b.dataset.act === 'take') {
    const it = box.toPhone.find(i => i.id === id);
    if (!it || it.kind === 'text') { N.take(id); return; }
    askWhere(it.kind === 'folder' ? `Thư mục "${it.name}"` : `"${it.name}"`, () => { local.downloads[id] = -1; render(); N.take(id); });
  } else if (b.dataset.act === 'canceldl') N.cancelDownload(id);
});
$('#listPut').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.closest('.item').dataset.id;
  if (b.dataset.act === 'open') { openBrowser(id, 'put'); return; }
  if (b.dataset.act === 'cancelup') N.cancelUpload(id);
  else if (b.dataset.act === 'remove') N.removeRemote(id);
});
$('#btnTakeAll').onclick = () => {
  const n = box.toPhone.filter(i => i.kind !== 'text' && local.downloads[i.id] == null).length;
  if (!n) { N.takeAll(); return; }
  askWhere(`${n} file / thư mục`, () => N.takeAll());
};

// ---------- hỏi nơi lưu khi bấm Lấy về ----------
let saveThen = null;
function askWhere(what, then) {
  if (!save.ask) { then(); return; }
  saveThen = then;
  $('#saveWhat').textContent = `Lưu ${what} vào:`;
  $('#saveName').textContent = '\u200E' + save.name + '\u200E';
  $('#saveNoAsk').checked = false;
  openSheet($('#sSave'));
}
$('#saveChange').onclick = () => N.chooseSaveDir();
$('#saveGo').onclick = () => {
  if ($('#saveNoAsk').checked) { N.setAskSave(false); toast('Lần sau sẽ tự lưu vào ' + save.name); }
  closeSheet($('#sSave'));
  const t = saveThen; saveThen = null; t && t();
};
function renderSave() {
  $('#saveName').textContent = '\u200E' + save.name + '\u200E';
  $('#setSaveName').textContent = save.name;
  $('#swAsk').checked = save.ask;
  $('#rowSaveReset').hidden = !save.custom;
  $('#btnOpenDl').hidden = save.custom;
}
$('#btnSaveDir').onclick = () => N.chooseSaveDir();
$('#btnSaveReset').onclick = () => N.resetSaveDir();
$('#swAsk').onchange = (e) => N.setAskSave(e.target.checked);
// Xóa tất cả: bấm lần 1 hỏi lại, bấm lần 2 (trong 3 giây) mới xóa
function disarm(b) { if (!b.classList.contains('armed')) return; b.classList.remove('armed'); b.querySelector('.t').textContent = 'Xóa tất cả'; clearTimeout(b._t); }
document.querySelectorAll('[data-clear]').forEach(b => b.onclick = () => {
  if (!b.classList.contains('armed')) {
    const n = b.dataset.clear === 'toPhone' ? box.toPhone.length : local.uploads.length + box.toPC.filter(i => i.status === 'ready').length;
    b.classList.add('armed'); b.querySelector('.t').textContent = `Xóa ${n} món?`;
    b._t = setTimeout(() => disarm(b), 3000);
    return;
  }
  disarm(b);
  N.clearAll(b.dataset.clear);
});
$('#btnPick').onclick = () => N.pickFiles();
$('#btnPickDir').onclick = () => N.pickFolder();
$('#btnText').onclick = () => N.readClipboard();
$('#btnSendText').onclick = () => {
  const t = $('#inText').value;
  if (!t.trim()) { toast('Chưa có chữ để gửi'); return; }
  N.sendText(t); closeSheet($('#sText')); $('#inText').value = '';
};
$('#btnScan').onclick = () => { $('#pairErr').textContent = ''; N.scanQr(); };
$('#btnRescan').onclick = () => { closeSheet($('#sSettings')); N.scanQr(); };
$('#btnManual').onclick = () => { $('#manualBox').hidden = false; $('#btnManual').hidden = true; $('#inAddr').focus(); };
$('#btnPairManual').onclick = () => {
  const a = $('#inAddr').value.trim(), c = $('#inCode').value.trim();
  if (!a || c.length !== 6) { $('#pairErr').textContent = 'Nhập địa chỉ PC và đủ 6 số mã ghép'; return; }
  $('#pairErr').textContent = 'Đang ghép…';
  N.pairManual(a, c);
};
// danh sách PC trong Cài đặt
function renderPcList() {
  const list = conn.pcs || [];
  $('#pcList').innerHTML = list.map(p => {
    const on = p.current && conn.status === 'connected';
    const sub = p.current ? (on ? 'Đã kết nối · ' + esc(conn.host) : 'Đang tìm trong wifi này…') : 'Tự kết nối khi ở cùng wifi';
    return `<div class="setrow pcrow"><span>${esc(p.name)}${p.current ? '<span class="tag">Đang dùng</span>' : ''}<small>${sub}</small></span>
      <span class="acts">${p.current ? '' : `<button class="btn" data-use="${esc(p.pcId)}">Dùng</button>`}<button class="btn danger" data-unpair="${esc(p.pcId)}">Bỏ ghép</button></span></div>`;
  }).join('');
}
$('#pcList').addEventListener('click', (e) => {
  const u = e.target.closest('[data-use]');
  if (u) { N.switchPc(u.dataset.use); toast('Đang chuyển PC…'); return; }
  const b = e.target.closest('[data-unpair]'); if (!b) return;
  if (b.dataset.confirm) { N.unpairPc(b.dataset.unpair); }
  else { b.dataset.confirm = '1'; b.textContent = 'Bấm lần nữa'; setTimeout(() => { if (b.isConnected) { b.dataset.confirm = ''; b.textContent = 'Bỏ ghép'; } }, 3000); }
});
$('#btnOpenDl').onclick = () => N.openDownloads();

// ---------- sheet ----------
function openSheet(s) { s.classList.add('open'); }
function closeSheet(s) { s.classList.remove('open'); }
document.querySelectorAll('.scrim').forEach(s => {
  s.addEventListener('click', (e) => { if (e.target === s) closeSheet(s); });
  s.querySelector('[data-close]').onclick = () => closeSheet(s);
});
window.onBack = () => {
  const s = [...document.querySelectorAll('.scrim')].reverse().find(x => x.classList.contains('open'));
  if (s) { closeSheet(s); return true; }
  if (br) { browserUp(); return true; }
  if (!$('#mainScreen').hidden && window.innerWidth < 600 && $('#seg').classList.contains('right')) { setTab('get'); return true; }
  return false;
};
$('#btnSettings').onclick = () => {
  $('#verTxt').textContent = 'v' + version;
  renderPcList();
  openSheet($('#sSettings'));
};

// ---------- cập nhật ----------
function renderUpd() {
  const b = $('#btnUpd');
  b.classList.remove('checking', 'latest-ok', 'avail', 'err');
  $('#latestBadge').hidden = upd.state !== 'latest';
  const bar = $('#updBar');
  bar.hidden = !['available', 'downloading', 'ready'].includes(upd.state);
  switch (upd.state) {
    case 'checking': b.classList.add('checking'); break;
    case 'latest': b.classList.add('latest-ok'); if (manualCheck) toast('Đang dùng bản mới nhất'); break;
    case 'available':
      b.classList.add('avail');
      $('#updTxt').textContent = upd.needPermission ? 'Cho phép M Sync cài app, rồi bấm lại' : `Có bản mới v${upd.version}`;
      $('#updGo').textContent = 'Cập nhật'; $('#updGo').disabled = false; break;
    case 'downloading': b.classList.add('checking'); $('#updTxt').textContent = `Đang tải bản mới… ${upd.percent || 0}%`; $('#updGo').disabled = true; break;
    case 'ready': $('#updTxt').textContent = `Bản v${upd.version} đã tải xong`; $('#updGo').textContent = 'Cài đặt'; $('#updGo').disabled = false; break;
    case 'error': b.classList.add('err'); if (manualCheck) toast('Không kiểm tra được bản cập nhật. Kiểm tra mạng rồi thử lại.'); break;
  }
  if (upd.state !== 'checking') manualCheck = false;
}
const checkUpd = () => { manualCheck = true; N.checkUpdate(); };
$('#btnUpd').onclick = checkUpd;
$('#btnUpd2').onclick = checkUpd;
$('#updGo').onclick = () => N.installUpdate();

// ---------- nhận từ Kotlin ----------
window.onNative = (type, d) => {
  switch (type) {
    case 'info': version = d.version; break;
    case 'conn': conn = d; render(); if ($('#sSettings').classList.contains('open')) renderPcList(); break;
    case 'box': box = d; render(); break;
    case 'local': {
      local = d;
      // món đã tải xong thì bỏ trạng thái chờ ở giao diện
      render(); break;
    }
    case 'toast': toast(d.msg, d.label, d.uri ? () => N.openUri(d.uri) : null); break;
    case 'update': upd = d; renderUpd(); break;
    case 'paired': $('#pairErr').textContent = ''; $('#manualBox').hidden = true; $('#btnManual').hidden = false; toast('Đã ghép với ' + d.name); N.vibrate && N.vibrate(); break;
    case 'pairError': $('#pairErr').textContent = d.msg; break;
    case 'tab': setTab(d.tab); break;
    case 'save': save = d; renderSave(); break;
    case 'clip':
      if (d.kind === 'file') { setTab('put'); toast('Đang gửi file đã copy'); }
      else { $('#inText').value = d.text || ''; openSheet($('#sText')); if (!d.text) setTimeout(() => $('#inText').focus(), 250); }
      break;
  }
};

render();
N.ready();

// ---------- giả lập khi mở bằng trình duyệt (để xem giao diện) ----------
function makeMock() {
  const q = new URLSearchParams(location.search);
  const send = (t, d) => setTimeout(() => window.onNative(t, d), 30);
  let mbox = {
    toPhone: [
      { id: 'a1', kind: 'text', name: 'Ghi chú: sửa lại timing tay trái frame 12–18', text: 'Ghi chú: sửa lại timing tay trái frame 12–18', size: 60, status: 'ready' },
      { id: 'a4', kind: 'folder', name: 'boss_spine_pack', size: 38 * 1024 ** 2, status: 'ready', files: [
        { path: 'boss.json', size: 820 * 1024 }, { path: 'boss.atlas', size: 4 * 1024 }, { path: 'images/boss.png', size: 21 * 1024 ** 2 },
        { path: 'images/fx/glow.png', size: 3 * 1024 ** 2 }, { path: 'images/fx/smoke_01.png', size: 2 * 1024 ** 2 }, { path: 'ref/concept_boss_final.psd', size: 12 * 1024 ** 2 }] },
      { id: 'a2', kind: 'file', name: 'char_idle_v3.psd', size: 248 * 1024 ** 2, status: 'ready' },
      { id: 'a3', kind: 'file', name: 'spine_export_boss.zip', size: 96 * 1024 ** 2, status: 'ready' }],
    toPC: [
      { id: 'b1', kind: 'text', name: 'https://www.artstation.com/artwork/ref-forest-mood', text: 'https://www.artstation.com/artwork/ref-forest-mood', size: 50, status: 'ready' },
      { id: 'b2', kind: 'file', name: 'ref_pose_01.jpg', size: 4.2 * 1024 ** 2, status: 'ready' }],
    used: 612 * 1024 ** 2, limit: 1024 ** 3
  };
  return {
    ready() {
      send('info', { version: '1.0.0' });
      send('conn', q.has('unpaired') ? { status: 'unpaired' } : { status: 'connected', pcName: 'Admin-PC', host: '192.168.1.9',
        pcs: [{ pcId: 'h', name: 'Admin-PC', current: true, host: '192.168.1.9' }, { pcId: 'w', name: 'CPU00170', current: false, host: '192.168.20.161' }] });
      send('box', mbox);
      send('local', { uploads: [{ id: 'u1', kind: 'file', name: 'screen_record_anim_test.mp4', size: 212 * 1024 ** 2, progress: .41, status: 'sending' }], downloads: {} });
      send('update', { state: 'latest' });
    },
    take(id) {
      const it = mbox.toPhone.find(i => i.id === id); if (!it) return;
      mbox = { ...mbox, toPhone: mbox.toPhone.filter(i => i.id !== id) };
      setTimeout(() => { send('local', { uploads: [], downloads: {} }); send('box', mbox); send('toast', it.kind === 'text' ? { msg: 'Đã sao chép · đã xóa khỏi hộp' } : { msg: 'Đã lưu vào Download/MSync · đã xóa khỏi hộp', label: 'Mở', uri: 'x' }); }, 600);
    },
    takeFolder(id, json) {
      const paths = JSON.parse(json);
      const it = mbox.toPhone.find(i => i.id === id); if (!it) return;
      setTimeout(() => {
        const files = it.files.filter(f => !paths.includes(f.path));
        mbox = { ...mbox, toPhone: files.length ? mbox.toPhone.map(i => i.id === id ? { ...i, files, size: files.reduce((a, f) => a + f.size, 0) } : i) : mbox.toPhone.filter(i => i.id !== id) };
        send('local', { uploads: [], downloads: {} }); send('box', mbox); send('toast', { msg: `Đã lưu ${paths.length} file vào Download/MSync/${it.name}`, label: 'Mở', uri: 'downloads' });
      }, 700);
    },
    chooseSaveDir() { send('save', { name: 'Pictures/Da Lat', ask: true, custom: true }); },
    resetSaveDir() { send('save', { name: 'Download/MSync', ask: true, custom: false }); },
    setAskSave(v) { send('save', { name: 'Download/MSync', ask: v, custom: false }); },
    pickFolder() { toast('(giả lập) mở chọn thư mục'); },
    takeAll() { mbox.toPhone.map(i => i.id).forEach(id => this.take(id)); },
    clearAll(dir) { if (dir === 'toPhone') mbox = { ...mbox, toPhone: [] }; else { mbox = { ...mbox, toPC: [] }; send('local', { uploads: [], downloads: {} }); } send('box', mbox); send('toast', { msg: 'Đã xóa khỏi hộp' }); },
    removeRemote(id) { mbox = { ...mbox, toPC: mbox.toPC.filter(i => i.id !== id) }; send('box', mbox); },
    cancelUpload() { send('local', { uploads: [], downloads: {} }); },
    cancelDownload() {}, pickFiles() { toast('(giả lập) mở chọn file'); }, readClipboard() { send('clip', { kind: 'text', text: 'https://example.com' }); },
    sendText(t) { send('toast', { msg: 'Đã gửi chữ lên PC' }); }, scanQr() { send('pairError', { msg: '(giả lập) mở camera quét QR' }); },
    pairManual() { send('pairError', { msg: 'Sai mã ghép. Kiểm tra lại 6 số trên PC.' }); },
    unpair() { send('conn', { status: 'unpaired' }); },
    unpairPc(id) { send('conn', { status: 'connected', pcName: 'Admin-PC', host: '192.168.1.9', pcs: [{ pcId: 'h', name: 'Admin-PC', current: true, host: '192.168.1.9' }] }); },
    switchPc(id) { send('conn', { status: 'searching', pcName: 'CPU00170', host: '', pcs: [{ pcId: 'h', name: 'Admin-PC', current: false }, { pcId: 'w', name: 'CPU00170', current: true }] }); }, checkUpdate() { send('update', { state: 'checking' }); setTimeout(() => send('update', { state: 'latest' }), 700); },
    installUpdate() {}, openUri() {}, openDownloads() {}, vibrate() {}
  };
}

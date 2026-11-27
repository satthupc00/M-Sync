// Hộp tạm: giữ danh sách file / chữ đang chờ lấy giữa PC và điện thoại.
// dir = 'toPhone' (PC gửi, điện thoại lấy) | 'toPC' (điện thoại gửi, PC lấy)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const LIMIT = 1024 * 1024 * 1024; // 1 GB
const TEXT_MAX = 1024 * 1024;      // 1 MB chữ

function uid() { return crypto.randomBytes(8).toString('hex'); }

function safeName(name) {
  let n = String(name || 'file').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  if (!n || n === '.' || n === '..') n = 'file';
  return n.slice(0, 180);
}

function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 10000; i++) {
    p = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(p)) return p;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

class Box extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.filesDir = path.join(dir, 'files');
    this.metaFile = path.join(dir, 'box.json');
    this.items = new Map();
    this.rev = 1;
    fs.mkdirSync(this.filesDir, { recursive: true });
    this._load();
  }

  _load() {
    let list = [];
    try { list = JSON.parse(fs.readFileSync(this.metaFile, 'utf8')); } catch { list = []; }
    for (const it of list) {
      if (it.kind === 'file') {
        if (it.status !== 'ready') { this._unlinkOwned(it); continue; } // upload dở dang
        if (!fs.existsSync(it.path)) continue;
      }
      it.progress = 0;
      this.items.set(it.id, it);
    }
    // dọn file mồ côi trong thư mục hộp
    const known = new Set([...this.items.values()].filter(i => i.owned).map(i => path.basename(i.path)));
    for (const f of fs.readdirSync(this.filesDir)) {
      if (!known.has(f)) { try { fs.rmSync(path.join(this.filesDir, f), { force: true }); } catch {} }
    }
    this._saveNow();
  }

  _saveNow() {
    const list = [...this.items.values()].map(({ progress, _stream, received, ...rest }) => rest);
    try { fs.writeFileSync(this.metaFile, JSON.stringify(list)); } catch {}
  }

  changed(save = true) {
    this.rev++;
    if (save) {
      clearTimeout(this._st);
      this._st = setTimeout(() => this._saveNow(), 300);
    }
    this.emit('change', this.rev);
  }

  // thông báo tiến độ, giới hạn ~4 lần/giây
  progressChanged() {
    if (this._pt) return;
    this._pt = setTimeout(() => { this._pt = null; this.changed(false); }, 250);
  }

  used() {
    let n = 0;
    for (const it of this.items.values()) n += it.kind === 'file' ? (it.size || 0) : Buffer.byteLength(it.text || '');
    return n;
  }

  limit() { return LIMIT; }

  get(id) { return this.items.get(id); }

  publicItem(it) {
    const o = { id: it.id, dir: it.dir, kind: it.kind, name: it.name, size: it.size, created: it.created, status: it.status, progress: it.progress || 0 };
    if (it.kind === 'text') o.text = it.text;
    return o;
  }

  snapshot() {
    const all = [...this.items.values()].sort((a, b) => b.created - a.created).map(i => this.publicItem(i));
    return { rev: this.rev, toPhone: all.filter(i => i.dir === 'toPhone'), toPC: all.filter(i => i.dir === 'toPC'), used: this.used(), limit: LIMIT };
  }

  fits(bytes) { return this.used() + bytes <= LIMIT; }

  // PC thêm file có sẵn trên máy (không chép, chỉ tham chiếu, file gốc giữ nguyên)
  addPcFile(filePath) {
    const st = fs.statSync(filePath);
    if (!st.isFile()) throw new Error('notfile');
    if (!this.fits(st.size)) throw new Error('full');
    const it = { id: uid(), dir: 'toPhone', kind: 'file', name: path.basename(filePath), size: st.size, path: filePath, owned: false, created: Date.now(), status: 'ready' };
    this.items.set(it.id, it); this.changed();
    return it;
  }

  // PC dán ảnh từ clipboard: ghi vào thư mục hộp
  addPcBuffer(name, buf) {
    if (!this.fits(buf.length)) throw new Error('full');
    const id = uid();
    const p = path.join(this.filesDir, id);
    fs.writeFileSync(p, buf);
    const it = { id, dir: 'toPhone', kind: 'file', name: safeName(name), size: buf.length, path: p, owned: true, created: Date.now(), status: 'ready' };
    this.items.set(id, it); this.changed();
    return it;
  }

  addText(dir, text) {
    text = String(text || '');
    if (!text.trim()) throw new Error('empty');
    if (Buffer.byteLength(text) > TEXT_MAX) throw new Error('toolong');
    const first = text.trim().split(/\r?\n/)[0].slice(0, 140);
    const it = { id: uid(), dir, kind: 'text', name: first, size: Buffer.byteLength(text), text, created: Date.now(), status: 'ready' };
    this.items.set(it.id, it); this.changed();
    return it;
  }

  // điện thoại bắt đầu gửi file lên
  beginUpload(name, size) {
    if (!this.fits(size)) throw new Error('full');
    const id = uid();
    const it = { id, dir: 'toPC', kind: 'file', name: safeName(name), size, path: path.join(this.filesDir, id), owned: true, created: Date.now(), status: 'uploading', received: 0 };
    this.items.set(id, it); this.changed();
    return it;
  }

  finishUpload(id) {
    const it = this.items.get(id); if (!it) return;
    it.status = 'ready'; it.progress = 0; delete it.received;
    this.changed();
    this.emit('received', it);
  }

  _unlinkOwned(it) {
    if (!it || !it.owned || !it.path) return;
    const rm = (n) => { try { fs.rmSync(it.path, { force: true }); } catch { if (n < 5) setTimeout(() => rm(n + 1), 1000); } };
    rm(0);
  }

  remove(id) {
    const it = this.items.get(id); if (!it) return false;
    if (it._stream) { try { it._stream.destroy(); } catch {} }
    this.items.delete(id);
    this._unlinkOwned(it);
    this.changed();
    return true;
  }

  // xoá hết 1 phía (gửi nhầm)
  clear(dir) {
    let n = 0;
    for (const it of [...this.items.values()]) {
      if (it.dir !== dir) continue;
      if (it._stream) { try { it._stream.destroy(); } catch {} }
      this.items.delete(it.id); this._unlinkOwned(it); n++;
    }
    if (n) this.changed();
    return n;
  }

  // PC lấy 1 file điện thoại gửi: chuyển vào thư mục lưu, rồi xoá khỏi hộp
  takeFile(id, saveDir) {
    const it = this.items.get(id);
    if (!it || it.dir !== 'toPC' || it.kind !== 'file' || it.status !== 'ready') throw new Error('notready');
    fs.mkdirSync(saveDir, { recursive: true });
    const dest = uniquePath(saveDir, safeName(it.name));
    try { fs.renameSync(it.path, dest); }
    catch { fs.copyFileSync(it.path, dest); fs.rmSync(it.path, { force: true }); }
    this.items.delete(id); this.changed();
    return dest;
  }

  // xoá các món để quá lâu (mặc định 24h)
  cleanup(maxAgeMs) {
    const now = Date.now(); let n = 0;
    for (const it of [...this.items.values()]) {
      if (it.status === 'ready' && now - it.created > maxAgeMs) { this.items.delete(it.id); this._unlinkOwned(it); n++; }
    }
    if (n) this.changed();
    return n;
  }
}

module.exports = { Box, safeName, uniquePath, LIMIT };

// Máy chủ LAN: điện thoại cùng wifi kết nối vào đây để gửi / lấy file.
// HTTP cổng 47800 (+ tối đa 9 cổng dự phòng), UDP 47801 để điện thoại tự tìm PC.
const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const HTTP_PORT = 47800;
const UDP_PORT = 47801;

function lanIps() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker|Loopback/i.test(name)) continue;
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
  }
  return out;
}

class Server extends EventEmitter {
  /** opts: { box, settings (obj), saveSettings(), pcId, pcName, version } */
  constructor(opts) {
    super();
    Object.assign(this, opts);
    this.port = 0;
    this.pairing = null; // { code, expires, fails }
    this.online = new Map(); // deviceId -> {ip, seen}
    this.waiters = new Set();
    this.box.on('change', () => this._wake());
  }

  start() {
    return new Promise((resolve) => {
      const tryPort = (p) => {
        const srv = http.createServer((q, s) => this._handle(q, s).catch(e => this._err(s, 500, String(e && e.message || e))));
        srv.requestTimeout = 0; srv.headersTimeout = 30000; srv.keepAliveTimeout = 5000;
        srv.once('error', (e) => {
          if (e.code === 'EADDRINUSE' && p < HTTP_PORT + 9) tryPort(p + 1);
          else { this.emit('error', e); resolve(0); }
        });
        srv.listen(p, '0.0.0.0', () => { this.http = srv; this.port = p; resolve(p); });
      };
      tryPort(HTTP_PORT);
    }).then((p) => { this._startUdp(); setInterval(() => this._sweepOnline(), 5000); return p; });
  }

  _startUdp() {
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('message', (msg, rinfo) => {
        if (String(msg).trim() !== 'MSYNC?') return;
        const reply = Buffer.from(JSON.stringify({ app: 'msync', pcId: this.pcId, name: this.pcName, port: this.port }));
        sock.send(reply, rinfo.port, rinfo.address);
      });
      sock.on('error', () => {});
      sock.bind(UDP_PORT, '0.0.0.0');
      this.udp = sock;
    } catch {}
  }

  // ---------- ghép điện thoại ----------
  startPairing() {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    this.pairing = { code, expires: Date.now() + 10 * 60 * 1000, fails: 0 };
    return { code, ips: lanIps(), port: this.port, pcId: this.pcId, name: this.pcName };
  }
  stopPairing() { this.pairing = null; }

  devices() {
    return (this.settings.devices || []).map(d => {
      const o = this.online.get(d.id);
      return { id: d.id, name: d.name, ip: o ? o.ip : d.lastIp || '', online: !!o };
    });
  }

  _sweepOnline() {
    const now = Date.now(); let ch = false;
    for (const [id, o] of this.online) if (now - o.seen > 40000) { this.online.delete(id); ch = true; }
    if (ch) this.emit('devices');
  }

  _seen(dev, ip) {
    ip = String(ip || '').replace(/^::ffff:/, '');
    const was = this.online.get(dev.id);
    this.online.set(dev.id, { ip, seen: Date.now() });
    if (!was || was.ip !== ip) {
      dev.lastIp = ip; this.saveSettings();
      this.emit('devices');
    }
  }

  // ---------- HTTP ----------
  _json(s, code, obj) {
    const b = Buffer.from(JSON.stringify(obj));
    s.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': b.length, 'Cache-Control': 'no-store' });
    s.end(b);
  }
  _err(s, code, msg) { if (!s.headersSent) this._json(s, code, { error: msg }); else try { s.destroy(); } catch {} }

  _auth(q) {
    const t = q.headers['x-msync-token'];
    if (!t) return null;
    const h = (x) => crypto.createHash('sha256').update(String(x)).digest();
    const ht = h(t);
    return (this.settings.devices || []).find(d => d.token && crypto.timingSafeEqual(h(d.token), ht)) || null;
  }

  _readJson(q, max = 2 * 1024 * 1024) {
    return new Promise((res, rej) => {
      let n = 0; const parts = [];
      q.on('data', c => { n += c.length; if (n > max) { rej(new Error('toolarge')); q.destroy(); } else parts.push(c); });
      q.on('end', () => { try { res(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { rej(e); } });
      q.on('error', rej);
    });
  }

  _wake() {
    for (const w of this.waiters) w();
    this.waiters.clear();
  }

  async _handle(q, s) {
    const url = new URL(q.url, 'http://x');
    const p = url.pathname;
    const ip = q.socket.remoteAddress;

    if (p === '/api/hello') return this._json(s, 200, { app: 'msync', pcId: this.pcId, name: this.pcName, version: this.version });

    if (p === '/api/pair' && q.method === 'POST') {
      const body = await this._readJson(q, 4096);
      const pr = this.pairing;
      if (!pr || Date.now() > pr.expires) return this._err(s, 403, 'nopair');
      if (String(body.code || '') !== pr.code) {
        pr.fails++; if (pr.fails >= 6) this.pairing = null;
        return this._err(s, 403, 'badcode');
      }
      const dev = { id: crypto.randomBytes(6).toString('hex'), name: String(body.name || 'Điện thoại').slice(0, 60), token: crypto.randomBytes(24).toString('hex'), lastIp: '' };
      // điện thoại ghép lại thì bỏ bản ghép cũ của chính nó
      this.settings.devices = (this.settings.devices || []).filter(d => d.id !== body.oldDeviceId);
      this.settings.devices.push(dev);
      this.saveSettings();
      this.pairing = null;
      this._seen(dev, ip);
      this.emit('paired', dev);
      return this._json(s, 200, { token: dev.token, deviceId: dev.id, pcId: this.pcId, name: this.pcName });
    }

    const dev = this._auth(q);
    if (!dev) return this._err(s, 401, 'unauthorized');
    this._seen(dev, ip);

    // trạng thái hộp, long-poll: chờ tới khi rev đổi (tối đa 25s)
    if (p === '/api/state') {
      const rev = Number(url.searchParams.get('rev') || 0);
      if (rev && rev === this.box.rev) {
        await new Promise(r => {
          const done = () => { clearTimeout(t); this.waiters.delete(done); r(); };
          const t = setTimeout(done, 25000);
          this.waiters.add(done);
          q.on('close', done);
        });
        if (s.destroyed) return;
        this._seen(dev, ip);
      }
      return this._json(s, 200, { ...this.box.snapshot(), pcName: this.pcName, pcId: this.pcId });
    }

    // điện thoại gửi file lên: PUT /api/upload, header X-Name, Content-Length
    if (p === '/api/upload' && q.method === 'PUT') {
      const size = Number(q.headers['content-length']);
      let name = 'file';
      try { name = decodeURIComponent(String(q.headers['x-name'] || 'file')); } catch {}
      if (!Number.isFinite(size) || size < 0) return this._err(s, 411, 'length');
      // file nằm trong 1 thư mục đang gửi: header X-Folder (id) + X-Path (đường dẫn tương đối)
      const folderId = String(q.headers['x-folder'] || '');
      let it, target, ff = null, base = 0;
      if (folderId) {
        it = this.box.get(folderId);
        if (!it || it.kind !== 'folder' || it.dir !== 'toPC' || it.status !== 'uploading') { q.resume(); return this._err(s, 404, 'nofolder'); }
        let rel = ''; try { rel = decodeURIComponent(String(q.headers['x-path'] || '')); } catch {}
        try { const r = this.box.folderFile(it, rel); ff = r.f; target = r.abs; } catch (e) { q.resume(); return this._err(s, 400, e.message); }
        if (ff.size !== size) { q.resume(); return this._err(s, 400, 'size'); }
        fs.mkdirSync(require('path').dirname(target), { recursive: true });
        base = it.files.filter(x => x.done).reduce((a, x) => a + x.size, 0);
      } else {
        try { it = this.box.beginUpload(name, size); } catch (e) { q.resume(); return this._err(s, 413, e.message); }
        target = it.path;
      }
      const out = fs.createWriteStream(target);
      it._stream = q;
      let got = 0, finished = false;
      q.on('data', (c) => {
        got += c.length; it.received = base + got;
        it.progress = it.size ? (base + got) / it.size : 1;
        this.box.progressChanged();
      });
      q.pipe(out);
      // lỗi giữa chừng: file lẻ thì bỏ; file trong thư mục thì xoá phần dở, điện thoại sẽ huỷ cả thư mục
      const fail = () => { if (finished) return; finished = true; out.destroy(); if (ff) { try { fs.rmSync(target, { force: true }); } catch {} } else this.box.remove(it.id); };
      q.on('aborted', fail);
      q.on('error', fail);
      out.on('error', () => { fail(); this._err(s, 500, 'write'); });
      out.on('finish', () => {
        if (finished) return;
        if (got !== size) { fail(); return this._err(s, 400, 'incomplete'); }
        finished = true;
        if (ff) this.box.folderFileDone(it, ff); else this.box.finishUpload(it.id);
        this._json(s, 200, { id: it.id });
      });
      return;
    }

    // điện thoại báo sắp gửi 1 thư mục
    if (p === '/api/folder' && q.method === 'POST') {
      const body = await this._readJson(q, 8 * 1024 * 1024);
      try { const it = this.box.beginFolder(body.name, body.files); return this._json(s, 200, { id: it.id }); }
      catch (e) { return this._err(s, e.message === 'full' ? 413 : 400, e.message); }
    }

    if (p === '/api/text' && q.method === 'POST') {
      const body = await this._readJson(q);
      try { const it = this.box.addText('toPC', body.text); this.emit('received', it); return this._json(s, 200, { id: it.id }); }
      catch (e) { return this._err(s, 400, e.message); }
    }

    let m;
    // điện thoại tải file PC gửi
    if ((m = p.match(/^\/api\/file\/([0-9a-f]+)$/)) && q.method === 'GET') {
      const it = this.box.get(m[1]);
      if (!it || it.dir !== 'toPhone' || (it.kind !== 'file' && it.kind !== 'folder')) return this._err(s, 404, 'notfound');
      let src = it.path, name = it.name;
      if (it.kind === 'folder') {
        try { const r = this.box.folderFile(it, url.searchParams.get('path')); src = r.abs; name = r.f.path.split('/').pop(); }
        catch { return this._err(s, 404, 'notfound'); }
      }
      let st; try { st = fs.statSync(src); } catch {
        if (it.kind === 'folder') { this.box.folderTaken(it.id, url.searchParams.get('path')); } else this.box.remove(it.id);
        return this._err(s, 410, 'gone');
      }
      s.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': st.size,
        'X-Name': encodeURIComponent(name), 'Cache-Control': 'no-store'
      });
      const rs = fs.createReadStream(src);
      it._stream = rs; it.status = 'sending'; it.progress = 0;
      let sent = 0;
      rs.on('data', (c) => { sent += c.length; it.progress = st.size ? sent / st.size : 1; this.box.progressChanged(); });
      const reset = () => { if (this.box.get(it.id) && it.status === 'sending') { it.status = 'ready'; it.progress = 0; delete it._stream; this.box.changed(false); } };
      rs.on('error', () => { reset(); try { s.destroy(); } catch {} });
      s.on('close', reset);
      rs.pipe(s);
      return;
    }

    // điện thoại báo đã lấy xong -> xoá khỏi hộp
    if ((m = p.match(/^\/api\/ack\/([0-9a-f]+)$/)) && q.method === 'POST') {
      const it = this.box.get(m[1]);
      if (it && it.dir === 'toPhone') {
        if (it.kind === 'folder' && url.searchParams.has('path')) this.box.folderTaken(it.id, url.searchParams.get('path'));
        else { this.box.remove(it.id); this.emit('taken', it); }
      }
      return this._json(s, 200, { ok: true });
    }

    // xoá tất cả 1 phía: { dir: 'toPC' | 'toPhone' }
    if (p === '/api/clear' && q.method === 'POST') {
      const body = await this._readJson(q, 1024);
      if (body.dir !== 'toPC' && body.dir !== 'toPhone') return this._err(s, 400, 'dir');
      return this._json(s, 200, { removed: this.box.clear(body.dir) });
    }

    // điện thoại huỷ món mình đã gửi
    if ((m = p.match(/^\/api\/item\/([0-9a-f]+)$/)) && q.method === 'DELETE') {
      const it = this.box.get(m[1]);
      if (it && it.dir === 'toPC') this.box.remove(it.id);
      return this._json(s, 200, { ok: true });
    }

    return this._err(s, 404, 'notfound');
  }
}

module.exports = { Server, lanIps, HTTP_PORT, UDP_PORT };

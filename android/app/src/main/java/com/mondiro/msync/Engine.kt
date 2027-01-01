package com.mondiro.msync

import android.content.ContentValues
import android.content.Context
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.DocumentsContract
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lõi kết nối với PC: tự tìm PC trong wifi, theo dõi hộp tạm, gửi / tải file.
 * Mọi sự kiện được báo ra ngoài qua [listener] dưới dạng (type, json).
 */
class Engine(private val ctx: Context) {

    var listener: ((String, JSONObject) -> Unit)? = null

    private val prefs = ctx.getSharedPreferences("msync", Context.MODE_PRIVATE)
    private val io = Executors.newCachedThreadPool()
    private val uploadQ = Executors.newSingleThreadExecutor()
    private val downloadQ = Executors.newSingleThreadExecutor()

    @Volatile var status = "unpaired"; private set
    // ---------- danh sách PC đã ghép (nhà, công ty…) ----------
    class Pc(val pcId: String, var name: String, var token: String, var deviceId: String,
             var host: String, var port: Int, var hosts: String) {
        fun json(): JSONObject = JSONObject().put("pcId", pcId).put("name", name).put("token", token).put("deviceId", deviceId)
            .put("host", host).put("port", port).put("hosts", hosts)
        companion object {
            fun from(o: JSONObject) = Pc(o.optString("pcId"), o.optString("name"), o.optString("token"), o.optString("deviceId"),
                o.optString("host"), o.optInt("port", 47800), o.optString("hosts"))
        }
    }
    private val pcs = CopyOnWriteArrayList<Pc>()
    @Volatile private var currentId: String = ""
    @Volatile private var host: String = ""
    @Volatile private var port: Int = 47800

    private fun loadPcs() {
        val raw = prefs.getString("pcs", null)
        if (raw != null) {
            try { val a = JSONArray(raw); for (i in 0 until a.length()) pcs.add(Pc.from(a.getJSONObject(i))) } catch (_: Exception) {}
        } else if (!prefs.getString("token", "").isNullOrEmpty()) {
            // chuyển từ bản cũ (chỉ nhớ 1 PC)
            pcs.add(Pc(prefs.getString("pcId", "") ?: "", prefs.getString("pcName", "") ?: "PC", prefs.getString("token", "") ?: "",
                prefs.getString("deviceId", "") ?: "", prefs.getString("host", "") ?: "", prefs.getInt("port", 47800), prefs.getString("hosts", "") ?: ""))
        }
        currentId = prefs.getString("current", null) ?: pcs.firstOrNull()?.pcId ?: ""
        cur()?.let { host = it.host; port = it.port }
        savePcs()
    }

    private fun savePcs() {
        val a = JSONArray(); for (p in pcs) a.put(p.json())
        prefs.edit().putString("pcs", a.toString()).putString("current", currentId)
            .remove("token").remove("pcId").remove("pcName").remove("host").remove("hosts").remove("port").remove("deviceId").apply()
    }

    private fun cur(): Pc? = pcs.firstOrNull { it.pcId == currentId } ?: pcs.firstOrNull()

    // đã tìm thấy PC p ở địa chỉ h:pt -> dùng PC này
    private fun choose(p: Pc, h: String, pt: Int) {
        val switched = p.pcId != currentId
        p.host = h; p.port = pt
        currentId = p.pcId; host = h; port = pt
        savePcs()
        if (switched) { rev = 0; lastBox = null; emit("conn", connJson()) }
    }
    @Volatile var lastBox: JSONObject? = null; private set
    private var rev = 0L

    private val running = AtomicBoolean(false)
    @Volatile private var foreground = false
    private var loopThread: Thread? = null

    // việc đang chạy trên máy
    data class FF(val uri: Uri, val path: String, val size: Long)
    data class Up(val id: String, val uri: Uri?, val text: String?, val name: String, var size: Long,
                  @Volatile var progress: Float = 0f, @Volatile var status: String = "queued",
                  @Volatile var cancel: Boolean = false, @Volatile var conn: HttpURLConnection? = null,
                  val files: List<FF>? = null, @Volatile var remoteId: String? = null)
    private val folderBase = ConcurrentHashMap<String, String>() // itemId -> tên thư mục đã chọn trong Download/MSync
    private val uploads = CopyOnWriteArrayList<Up>()
    private val downloads = ConcurrentHashMap<String, Float>() // itemId -> tiến độ (-1 = chờ)
    private val downloadCancel = ConcurrentHashMap<String, Boolean>()

    val token: String get() = cur()?.token ?: ""
    val pcName: String get() = cur()?.name ?: ""
    val paired: Boolean get() = pcs.isNotEmpty()

    init { loadPcs(); if (paired) status = "searching" }

    fun busy(): Boolean = uploads.isNotEmpty() || downloads.isNotEmpty()

    // ---------- vòng theo dõi ----------
    fun setForeground(fg: Boolean) {
        foreground = fg
        if (fg || busy()) startLoop()
    }

    @Synchronized
    private fun shouldExit(): Boolean {
        if (!foreground && !busy()) { running.set(false); return true }
        return false
    }

    @Synchronized
    private fun startLoop() {
        if (running.get()) { loopThread?.interrupt(); return }
        running.set(true)
        loopThread = Thread({ loop() }, "msync-loop").apply { isDaemon = true; start() }
    }

    private fun loop() {
        var fails = 0
        while (running.get()) {
            if (shouldExit()) return
            if (!paired) { setStatus("unpaired"); sleep(1500); continue }
            if (host.isEmpty() || fails >= 2) {
                setStatus("searching")
                if (!discover()) { fails++; sleep(if (fails < 6) 2000 else 5000); continue }
                fails = 0
            }
            try {
                val (code, body) = request("GET", "/api/state?rev=$rev", null, readTimeout = 35000)
                if (code == 401) { onUnauthorized(); continue }
                if (code != 200) throw Exception("http $code")
                val j = JSONObject(body)
                rev = j.optLong("rev")
                lastBox = j
                fails = 0
                setStatus("connected")
                val nm = j.optString("pcName")
                cur()?.let { c -> if (nm.isNotEmpty() && nm != c.name) { c.name = nm; savePcs(); emit("conn", connJson()) } }
                emit("box", j)
            } catch (e: InterruptedException) {
                // bị đánh thức để làm mới
            } catch (e: Exception) {
                fails++
                rev = 0
                if (status == "connected") setStatus("searching")
                sleep(1000)
            }
        }
    }

    fun refresh() { rev = 0; loopThread?.interrupt() }

    private fun onUnauthorized() {
        val c = cur() ?: return
        pcs.remove(c)
        currentId = pcs.firstOrNull()?.pcId ?: ""
        host = ""; rev = 0; lastBox = null
        savePcs()
        setStatus(if (paired) "searching" else "unpaired")
        emit("conn", connJson())
        toast("${c.name} đã bỏ ghép điện thoại này. Quét mã QR để ghép lại.")
    }

    private fun setStatus(s: String) {
        if (status == s) return
        status = s
        emit("conn", connJson())
    }

    fun connJson(): JSONObject {
        val a = JSONArray()
        val c = cur()
        for (p in pcs) a.put(JSONObject().put("pcId", p.pcId).put("name", p.name).put("current", p === c).put("host", p.host))
        return JSONObject().put("status", status).put("pcName", pcName).put("host", host).put("pcs", a)
    }

    private fun sleep(ms: Long) { try { Thread.sleep(ms) } catch (_: InterruptedException) {} }

    // ---------- tìm PC trong wifi (UDP) ----------
    private fun discover(): Boolean {
        val c = cur()
        val order = listOfNotNull(c) + pcs.filter { it !== c }
        // thử địa chỉ cũ của từng PC trước (PC đang dùng trước)
        for (p in order) if (p.host.isNotEmpty() && hello(p.host, p.port, p.pcId)) { choose(p, p.host, p.port); return true }
        for (p in order) for (h in p.hosts.split(",").filter { it.isNotBlank() && it != p.host }) {
            if (hello(h, p.port, p.pcId)) { choose(p, h, p.port); return true }
        }
        // hỏi cả mạng wifi bằng UDP
        val found = mutableListOf<Triple<Pc, String, Int>>()
        try {
            DatagramSocket().use { s ->
                s.broadcast = true
                s.soTimeout = 400
                val msg = "MSYNC?".toByteArray()
                val targets = mutableSetOf<InetAddress>(InetAddress.getByName("255.255.255.255"))
                targets.addAll(subnetBroadcasts())
                val until = System.currentTimeMillis() + 1800
                var round = 0
                while (System.currentTimeMillis() < until) {
                    if (round++ % 3 == 0) for (t in targets) try { s.send(DatagramPacket(msg, msg.size, t, 47801)) } catch (_: Exception) {}
                    try {
                        val buf = ByteArray(1024)
                        val pk = DatagramPacket(buf, buf.size)
                        s.receive(pk)
                        val j = JSONObject(String(pk.data, 0, pk.length))
                        if (j.optString("app") != "msync") continue
                        val p = pcs.firstOrNull { it.pcId == j.optString("pcId") } ?: continue
                        val h = pk.address.hostAddress ?: continue
                        if (found.none { it.first === p }) found.add(Triple(p, h, j.optInt("port", 47800)))
                        if (p === c) break  // thấy PC đang dùng thì dừng luôn
                    } catch (_: java.net.SocketTimeoutException) {}
                }
            }
        } catch (_: Exception) {}
        val pick = found.sortedBy { if (it.first === c) 0 else 1 }
        for ((p, h, pt) in pick) if (hello(h, pt, p.pcId)) { choose(p, h, pt); return true }
        return false
    }

    private fun subnetBroadcasts(): List<InetAddress> {
        val out = mutableListOf<InetAddress>()
        try {
            val cm = ctx.getSystemService(ConnectivityManager::class.java)
            for (n in cm.allNetworks) {
                val lp = cm.getLinkProperties(n) ?: continue
                for (la in lp.linkAddresses) {
                    val a = la.address as? Inet4Address ?: continue
                    if (a.isLoopbackAddress) continue
                    val pre = la.prefixLength
                    val ip = a.address.fold(0L) { acc, b -> (acc shl 8) or (b.toLong() and 0xff) }
                    val mask = if (pre == 0) 0L else (0xffffffffL shl (32 - pre)) and 0xffffffffL
                    val bc = (ip and mask) or (mask.inv() and 0xffffffffL)
                    out.add(InetAddress.getByAddress(byteArrayOf((bc shr 24).toByte(), (bc shr 16).toByte(), (bc shr 8).toByte(), bc.toByte())))
                }
            }
        } catch (_: Exception) {}
        return out
    }

    private fun hello(h: String, p: Int, pcId: String): Boolean = try {
        val c = (URL("http://$h:$p/api/hello").openConnection() as HttpURLConnection).apply { connectTimeout = 1200; readTimeout = 2000 }
        val ok = c.responseCode == 200 && JSONObject(c.inputStream.bufferedReader().readText()).let { it.optString("app") == "msync" && (pcId.isEmpty() || it.optString("pcId") == pcId) }
        c.disconnect(); ok
    } catch (_: Exception) { false }


    // ---------- HTTP ----------
    private fun open(method: String, path: String, readTimeout: Int = 15000): HttpURLConnection {
        val c = URL("http://$host:$port$path").openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 4000
        c.readTimeout = readTimeout
        c.setRequestProperty("X-MSync-Token", token)
        return c
    }

    private fun request(method: String, path: String, body: JSONObject?, readTimeout: Int = 15000): Pair<Int, String> {
        val c = open(method, path, readTimeout)
        try {
            if (body != null) {
                val b = body.toString().toByteArray()
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.setFixedLengthStreamingMode(b.size)
                c.outputStream.use { it.write(b) }
            }
            val code = c.responseCode
            val txt = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: ""
            return code to txt
        } finally { c.disconnect() }
    }

    // ---------- ghép ----------
    fun deviceName(): String {
        val n = try { Settings.Global.getString(ctx.contentResolver, "device_name") } catch (_: Exception) { null }
        return (n ?: Build.MODEL ?: "Điện thoại").take(60)
    }

    /** qr: msync://pair?h=ip1,ip2&p=47800&c=123456&id=pcid&n=name */
    fun pairFromQr(qr: String) {
        val u = try { Uri.parse(qr) } catch (_: Exception) { null }
        if (u == null || u.scheme != "msync" || u.host != "pair") { emit("pairError", JSONObject().put("msg", "Mã QR này không phải của M Sync")); return }
        val hosts = (u.getQueryParameter("h") ?: "").split(",").filter { it.isNotBlank() }
        val p = u.getQueryParameter("p")?.toIntOrNull() ?: 47800
        val code = u.getQueryParameter("c") ?: ""
        pair(hosts, p, code, u.getQueryParameter("id") ?: "")
    }

    fun pairManual(addr: String, code: String) {
        val a = addr.trim()
        val h = a.substringBefore(":")
        val p = a.substringAfter(":", "47800").toIntOrNull() ?: 47800
        if (h.isEmpty()) { emit("pairError", JSONObject().put("msg", "Nhập địa chỉ PC (vd 192.168.1.12)")); return }
        pair(listOf(h), p, code.trim(), "")
    }

    private fun pair(hosts: List<String>, p: Int, code: String, qrPcId: String) {
        io.execute {
            var lastErr = "Không kết nối được PC. Kiểm tra 2 máy cùng wifi và app M Sync trên PC đang mở."
            for (h in hosts) {
                try {
                    val c = (URL("http://$h:$p/api/pair").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"; connectTimeout = 2500; readTimeout = 5000; doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                    val body = JSONObject().put("code", code).put("name", deviceName()).put("oldDeviceId", pcs.firstOrNull { it.pcId == qrPcId }?.deviceId ?: "").toString().toByteArray()
                    c.outputStream.use { it.write(body) }
                    val rc = c.responseCode
                    val txt = (if (rc < 400) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: ""
                    c.disconnect()
                    if (rc == 200) {
                        val j = JSONObject(txt)
                        val id = j.optString("pcId")
                        val pc = pcs.firstOrNull { it.pcId == id } ?: Pc(id, "", "", "", "", p, "").also { pcs.add(it) }
                        pc.name = j.optString("name").ifEmpty { "PC" }
                        pc.token = j.getString("token"); pc.deviceId = j.optString("deviceId")
                        pc.hosts = hosts.joinToString(",")
                        currentId = ""  // để choose() coi như đổi PC
                        choose(pc, h, p)
                        rev = 0
                        status = "searching"
                        emit("paired", JSONObject().put("name", j.optString("name")))
                        emit("conn", connJson())
                        startLoop(); refresh()
                        return@execute
                    }
                    val err = try { JSONObject(txt).optString("error") } catch (_: Exception) { "" }
                    lastErr = when (err) {
                        "badcode" -> "Sai mã ghép. Kiểm tra lại 6 số trên PC."
                        "nopair" -> "Mã đã hết hạn. Trên PC bấm \"Ghép điện thoại mới\" để lấy mã mới."
                        else -> "PC báo lỗi ($rc)"
                    }
                    if (err == "badcode" || err == "nopair") break
                } catch (_: Exception) {}
            }
            emit("pairError", JSONObject().put("msg", lastErr))
        }
    }

    /** bỏ ghép 1 PC (pcId rỗng = PC đang dùng) */
    fun unpair(pcId: String = "") {
        val p = if (pcId.isEmpty()) cur() else pcs.firstOrNull { it.pcId == pcId }
        if (p == null) return
        val wasCurrent = p === cur()
        pcs.remove(p)
        if (wasCurrent) {
            currentId = pcs.firstOrNull()?.pcId ?: ""
            host = ""; rev = 0; lastBox = null
            emit("box", JSONObject().put("toPhone", JSONArray()).put("toPC", JSONArray()).put("used", 0).put("limit", 1073741824L))
        }
        savePcs()
        status = if (!paired) "unpaired" else if (wasCurrent) "searching" else status
        emit("conn", connJson())
        if (wasCurrent) refresh()
    }

    /** chuyển sang dùng PC khác trong danh sách */
    fun switchPc(pcId: String) {
        val p = pcs.firstOrNull { it.pcId == pcId } ?: return
        if (p === cur()) return
        currentId = p.pcId; host = ""; rev = 0; lastBox = null
        savePcs()
        status = "searching"
        emit("box", JSONObject().put("toPhone", JSONArray()).put("toPC", JSONArray()).put("used", 0).put("limit", 1073741824L))
        emit("conn", connJson())
        startLoop(); refresh()
    }

    // ---------- gửi lên PC ----------
    fun enqueueUris(uris: List<Uri>) {
        if (!paired) { toast("Chưa ghép với PC"); return }
        for (u in uris) {
            var name = "file"; var size = -1L
            try {
                ctx.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        c.getString(0)?.let { name = it }
                        if (!c.isNull(1)) size = c.getLong(1)
                    }
                }
            } catch (_: Exception) {}
            if (name == "file") u.lastPathSegment?.substringAfterLast('/')?.let { if (it.isNotBlank()) name = it }
            val up = Up(id = "u" + System.nanoTime(), uri = u, text = null, name = name, size = size)
            uploads.add(up)
            uploadQ.execute { runUpload(up) }
        }
        emitLocal(); TransferService.update(ctx, this)
        startLoop()
    }

    /** gửi cả 1 thư mục (chọn bằng trình chọn thư mục của Android) */
    fun enqueueFolder(tree: Uri) {
        if (!paired) { toast("Chưa ghép với PC"); return }
        io.execute {
            try {
                val cr = ctx.contentResolver
                val rootId = DocumentsContract.getTreeDocumentId(tree)
                var rootName = "Thư mục"
                cr.query(DocumentsContract.buildDocumentUriUsingTree(tree, rootId), arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0)?.let { rootName = it }
                }
                val files = mutableListOf<FF>()
                val stack = ArrayDeque<Pair<String, String>>()
                stack.add(rootId to "")
                while (stack.isNotEmpty()) {
                    val (docId, prefix) = stack.removeLast()
                    val kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
                    cr.query(kids, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                        DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE), null, null, null)?.use { c ->
                        while (c.moveToNext()) {
                            val cid = c.getString(0) ?: continue
                            val nm = (c.getString(1) ?: continue).replace('/', '_')
                            if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) stack.add(cid to "$prefix$nm/")
                            else files.add(FF(DocumentsContract.buildDocumentUriUsingTree(tree, cid), "$prefix$nm", if (c.isNull(3)) 0L else c.getLong(3)))
                        }
                    }
                }
                if (files.isEmpty()) { toast("Thư mục trống, không có file nào để gửi"); return@execute }
                val total = files.sumOf { it.size }
                if (total > 1073741824L) { toast("Thư mục lớn hơn 1 GB, không gửi được"); return@execute }
                val up = Up(id = "d" + System.nanoTime(), uri = null, text = null, name = rootName, size = total, files = files.sortedBy { it.path })
                uploads.add(up)
                emitLocal(); TransferService.update(ctx, this)
                startLoop()
                uploadQ.execute { runUpload(up) }
            } catch (e: Exception) { toast("Không đọc được thư mục: ${e.message ?: ""}") }
        }
    }

    // đẩy 1 luồng dữ liệu lên PC (PUT /api/upload)
    private fun putStream(up: Up, uri: Uri, size: Long, headers: Map<String, String>, onSent: (Long) -> Unit) {
        val input = ctx.contentResolver.openInputStream(uri) ?: throw Exception("Không đọc được file")
        val c = open("PUT", "/api/upload", 60000)
        up.conn = c
        c.doOutput = true
        for ((k, v) in headers) c.setRequestProperty(k, v)
        c.setRequestProperty("Content-Type", "application/octet-stream")
        c.setFixedLengthStreamingMode(size)
        input.use { inp ->
            c.outputStream.use { out ->
                val buf = ByteArray(1 shl 16); var sent = 0L; var last = 0L
                while (true) {
                    if (up.cancel) throw InterruptedException()
                    val n = inp.read(buf); if (n < 0) break
                    out.write(buf, 0, n); sent += n
                    onSent(sent)
                    val now = System.currentTimeMillis()
                    if (now - last > 200) { last = now; emitLocal() }
                }
            }
        }
        val code = c.responseCode
        val body = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.readText() ?: ""
        c.disconnect()
        if (code != 200) throw Exception(errMsg(code, body))
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    fun sendText(text: String) {
        if (!paired) { toast("Chưa ghép với PC"); return }
        if (text.isBlank()) { toast("Chưa có chữ để gửi"); return }
        val up = Up(id = "t" + System.nanoTime(), uri = null, text = text, name = text.trim().lineSequence().first().take(140), size = text.toByteArray().size.toLong())
        uploads.add(up)
        emitLocal()
        uploadQ.execute { runUpload(up) }
    }

    private fun runUpload(up: Up) {
        if (up.cancel) { uploads.remove(up); emitLocal(); return }
        up.status = "sending"; emitLocal()
        try {
            if (up.text != null) {
                val (code, body) = request("POST", "/api/text", JSONObject().put("text", up.text))
                if (code != 200) throw Exception(errMsg(code, body))
                toast("Đã gửi chữ lên PC")
            } else if (up.files != null) {
                val arr = JSONArray()
                for (f in up.files) arr.put(JSONObject().put("path", f.path).put("size", f.size))
                val (code, body) = request("POST", "/api/folder", JSONObject().put("name", up.name).put("files", arr), readTimeout = 30000)
                // PC chạy bản cũ (chưa có tính năng nhận thư mục)
                if (code == 404) throw Exception("M Sync trên PC là bản cũ, chưa nhận được thư mục. Trên PC bấm nút cập nhật (mũi tên xoay) rồi gửi lại.")
                if (code != 200) throw Exception(errMsg(code, body))
                up.remoteId = JSONObject(body).getString("id")
                var done = 0L
                for (f in up.files) {
                    if (up.cancel) throw InterruptedException()
                    putStream(up, f.uri, f.size, mapOf("X-Folder" to up.remoteId!!, "X-Path" to enc(f.path))) { sent ->
                        up.progress = if (up.size > 0) (done + sent).toFloat() / up.size else 1f
                    }
                    done += f.size
                }
                up.remoteId = null
                toast("Đã gửi thư mục ${up.name} (${up.files.size} file)")
            } else {
                var size = up.size
                if (size < 0) {
                    // không biết dung lượng: đếm trước
                    size = 0
                    ctx.contentResolver.openInputStream(up.uri!!)?.use { s -> val b = ByteArray(1 shl 16); while (true) { val n = s.read(b); if (n < 0) break; size += n } }
                    up.size = size
                }
                if (size > 1073741824L) throw Exception("File lớn hơn 1 GB")
                val total = size
                putStream(up, up.uri!!, size, mapOf("X-Name" to enc(up.name))) { sent -> up.progress = if (total > 0) sent.toFloat() / total else 1f }
            }
        } catch (e: InterruptedException) {
            toast("Đã hủy gửi ${up.name}")
        } catch (e: Exception) {
            if (up.cancel) toast("Đã hủy gửi ${up.name}")
            else toast("Gửi ${up.name} không được: ${friendly(e)}")
        } finally {
            try { up.conn?.disconnect() } catch (_: Exception) {}
            // thư mục gửi dở thì xoá phần đã gửi trên PC
            up.remoteId?.let { rid -> try { request("DELETE", "/api/item/$rid", null) } catch (_: Exception) {} }
            uploads.remove(up)
            emitLocal(); TransferService.update(ctx, this)
            refresh()
        }
    }

    // lỗi mạng -> câu dễ hiểu
    private fun friendly(e: Exception): String = when (e) {
        is java.net.ConnectException, is java.net.SocketTimeoutException, is java.net.NoRouteToHostException ->
            "không kết nối được PC. Kiểm tra 2 máy cùng wifi và M Sync trên PC đang mở"
        is java.net.SocketException -> "mất kết nối với PC giữa chừng"
        else -> e.message ?: "lỗi mạng"
    }

    private fun errMsg(code: Int, body: String): String {
        val e = try { JSONObject(body).optString("error") } catch (_: Exception) { "" }
        return when {
            e == "full" || code == 413 -> "Hộp tạm đầy (tối đa 1 GB)"
            code == 401 -> "PC đã bỏ ghép"
            e == "nofolder" -> "PC đã hủy thư mục này"
            else -> "PC báo lỗi $code"
        }
    }

    fun cancelUpload(id: String) {
        val up = uploads.firstOrNull { it.id == id } ?: return
        up.cancel = true
        if (up.status == "queued") { uploads.remove(up); emitLocal() }
        else io.execute { try { up.conn?.disconnect() } catch (_: Exception) {} }
    }

    /** xoá món mình đã gửi (chờ PC lấy) */
    fun removeRemote(id: String) {
        io.execute {
            try { request("DELETE", "/api/item/$id", null) } catch (_: Exception) { toast("Không xóa được, mất kết nối PC") }
            refresh()
        }
    }

    /** xoá tất cả 1 phía (gửi nhầm). dir = "toPC" (mình gửi) | "toPhone" (PC gửi) */
    fun clearAll(dir: String) {
        if (dir == "toPC") for (u in uploads) cancelUpload(u.id)
        else for (k in downloads.keys) cancelDownload(k)
        io.execute {
            try {
                val (code, body) = request("POST", "/api/clear", JSONObject().put("dir", dir))
                val n = if (code == 200) JSONObject(body).optInt("removed") else -1
                if (n >= 0) toast(if (n > 0) "Đã xóa $n món khỏi hộp" else "Hộp đã trống") else toast("Không xóa được, PC báo lỗi $code")
            } catch (_: Exception) { toast("Không xóa được, mất kết nối PC") }
            refresh()
        }
    }

    // ---------- lấy về từ PC ----------
    private fun findItem(id: String): JSONObject? {
        val arr = lastBox?.optJSONArray("toPhone") ?: return null
        for (i in 0 until arr.length()) { val o = arr.getJSONObject(i); if (o.optString("id") == id) return o }
        return null
    }

    fun take(id: String, quiet: Boolean = false) {
        val it = findItem(id) ?: return
        if (downloads.containsKey(id)) return
        if (it.optString("kind") == "text") {
            Clip.copy(ctx, it.optString("text"))
            io.execute {
                try { request("POST", "/api/ack/$id", null) } catch (_: Exception) {}
                refresh()
            }
            if (!quiet) toast("Đã sao chép · đã xóa khỏi hộp")
            return
        }
        if (it.optString("kind") == "folder") { takeFolder(id, null); return }
        downloads[id] = -1f
        emitLocal(); TransferService.update(ctx, this)
        startLoop()
        downloadQ.execute { runDownload(id, it.optString("name", "file"), it.optLong("size")) }
    }

    /** lấy các file trong 1 thư mục PC gửi. paths = null: lấy hết */
    fun takeFolder(id: String, paths: List<String>?) {
        val it = findItem(id) ?: return
        if (downloads.containsKey(id)) return
        val all = it.optJSONArray("files") ?: return
        val want = paths?.toHashSet()
        val list = mutableListOf<Pair<String, Long>>()
        for (i in 0 until all.length()) {
            val f = all.getJSONObject(i); val p = f.optString("path")
            if (want == null || p in want) list.add(p to f.optLong("size"))
        }
        if (list.isEmpty()) return
        downloads[id] = -1f
        emitLocal(); TransferService.update(ctx, this)
        startLoop()
        downloadQ.execute { runFolderDownload(id, it.optString("name", "Thư mục"), list) }
    }

    fun takeAll() {
        val arr = lastBox?.optJSONArray("toPhone") ?: return
        val texts = mutableListOf<String>()
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.optString("kind") == "text") texts.add(o.optString("id")) else take(o.optString("id"), true)
        }
        if (texts.isNotEmpty()) {
            val all = texts.mapNotNull { findItem(it)?.optString("text") }.joinToString("\n\n")
            Clip.copy(ctx, all)
            io.execute { for (t in texts) try { request("POST", "/api/ack/$t", null) } catch (_: Exception) {}; refresh() }
            toast("Đã sao chép ${texts.size} đoạn chữ")
        }
    }

    fun cancelDownload(id: String) { if (downloads.containsKey(id)) downloadCancel[id] = true }

    // tải 1 file từ PC vào Download/... ; trả về Uri file đã lưu
    // ---------- nơi lưu file nhận về ----------
    // mặc định Download/MSync (MediaStore); hoặc 1 thư mục người dùng chọn (cây thư mục SAF)
    val askSave: Boolean get() = prefs.getBoolean("askSave", true)
    fun setAskSave(v: Boolean) { prefs.edit().putBoolean("askSave", v).apply(); emit("save", saveJson()) }

    private fun saveTree(): Uri? {
        val s = prefs.getString("saveTree", null) ?: return null
        val u = Uri.parse(s)
        // còn quyền ghi không? (người dùng có thể đã thu hồi)
        val ok = ctx.contentResolver.persistedUriPermissions.any { it.uri == u && it.isWritePermission }
        if (!ok) { prefs.edit().remove("saveTree").remove("saveName").apply(); return null }
        return u
    }
    fun saveName(): String = if (saveTree() != null) prefs.getString("saveName", "Thư mục đã chọn") ?: "Thư mục đã chọn" else "Download/MSync"
    fun saveJson(): JSONObject = JSONObject().put("name", saveName()).put("ask", askSave).put("custom", saveTree() != null)

    fun setSaveTree(tree: Uri?) {
        if (tree == null) prefs.edit().remove("saveTree").remove("saveName").apply()
        else {
            // tên dễ đọc: "primary:Pictures/Da Lat" -> "Pictures/Da Lat"
            val docId = try { DocumentsContract.getTreeDocumentId(tree) } catch (_: Exception) { "" }
            var nm = docId.substringAfter(':', docId).ifEmpty { "Bộ nhớ trong" }
            if (!docId.startsWith("primary:")) nm = (docId.substringBefore(':') + "/" + nm).trimEnd('/')
            prefs.edit().putString("saveTree", tree.toString()).putString("saveName", nm).apply()
        }
        emit("save", saveJson())
    }

    private fun treeRoot(tree: Uri): Uri = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))

    // tìm thư mục con tên `name` trong `parent`, không có thì tạo
    private fun childDir(tree: Uri, parent: Uri, name: String): Uri {
        val cr = ctx.contentResolver
        val kids = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent))
        cr.query(kids, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE), null, null, null)?.use { c ->
            while (c.moveToNext()) if (c.getString(1) == name && c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR)
                return DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0))
        }
        return DocumentsContract.createDocument(cr, parent, DocumentsContract.Document.MIME_TYPE_DIR, name) ?: throw Exception("Không tạo được thư mục $name")
    }

    private fun displayName(u: Uri): String = try {
        ctx.contentResolver.query(u, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c -> if (c.moveToFirst()) c.getString(0) else null }
    } catch (_: Exception) { null } ?: ""

    /** dir: String = đường dẫn trong MediaStore (vd "Download/MSync"); Uri = thư mục trong cây đã chọn */
    private fun saveOne(id: String, query: String, name: String, dir: Any, onGot: (Long, Long) -> Unit): Uri {
        val cr = ctx.contentResolver
        val c = open("GET", "/api/file/$id$query", 60000)
        val code = c.responseCode
        if (code != 200) { c.disconnect(); throw Exception(if (code == 404 || code == 410) "File không còn trong hộp" else "PC báo lỗi $code") }
        val realName = c.getHeaderField("X-Name")?.let { try { URLDecoder.decode(it, "UTF-8") } catch (_: Exception) { null } } ?: name
        val total = c.contentLengthLong
        val inTree = dir is Uri
        val dest: Uri = try {
            if (dir is Uri) DocumentsContract.createDocument(cr, dir, Mime.of(realName), realName) ?: throw Exception("Không tạo được file $realName")
            else cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, realName)
                put(MediaStore.Downloads.MIME_TYPE, Mime.of(realName))
                put(MediaStore.Downloads.RELATIVE_PATH, dir as String)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }) ?: throw Exception("Không tạo được file trong Download")
        } catch (e: Exception) { c.disconnect(); throw e }
        try {
            c.inputStream.use { inp ->
                (cr.openOutputStream(dest) ?: throw Exception("Không ghi được file")).use { out ->
                    val buf = ByteArray(1 shl 16); var got = 0L; var last = 0L
                    while (true) {
                        if (downloadCancel[id] == true) throw InterruptedException()
                        val n = inp.read(buf); if (n < 0) break
                        out.write(buf, 0, n); got += n
                        onGot(got, total)
                        val now = System.currentTimeMillis()
                        if (now - last > 200) { last = now; emitLocal() }
                    }
                    if (total > 0 && got != total) throw Exception("Mất kết nối giữa chừng")
                }
            }
            c.disconnect()
            if (!inTree) cr.update(dest, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            return dest
        } catch (e: Exception) {
            try { c.disconnect() } catch (_: Exception) {}
            try { if (inTree) DocumentsContract.deleteDocument(cr, dest) else cr.delete(dest, null, null) } catch (_: Exception) {}
            throw e
        }
    }

    private fun runDownload(id: String, name: String, size: Long) {
        try {
            if (downloadCancel[id] == true) throw InterruptedException()
            downloads[id] = 0f; emitLocal()
            val tree = saveTree()
            val where = saveName()
            val dest = saveOne(id, "", name, if (tree != null) treeRoot(tree) else "Download/MSync") { got, total ->
                val t = if (total > 0) total else size
                downloads[id] = if (t > 0) got.toFloat() / t else 0f
            }
            try { request("POST", "/api/ack/$id", null) } catch (_: Exception) {}
            emit("toast", JSONObject().put("msg", "Đã lưu vào $where · đã xóa khỏi hộp").put("label", "Mở").put("uri", dest.toString()))
        } catch (e: InterruptedException) {
            toast("Đã hủy tải $name")
        } catch (e: Exception) {
            toast("Tải $name không được: ${friendly(e)}")
        } finally {
            downloadCancel.remove(id)
            downloads.remove(id)
            emitLocal(); TransferService.update(ctx, this)
            refresh()
        }
    }

    // chọn tên thư mục chưa có trong Download/MSync (tránh trộn với thư mục cũ)
    private fun uniqueFolder(name: String): String {
        val clean = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim().ifEmpty { "Thư mục" }
        fun exists(n: String): Boolean = try {
            ctx.contentResolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, arrayOf(MediaStore.MediaColumns._ID),
                "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?", arrayOf("Download/MSync/$n/%"), null)?.use { it.count > 0 } ?: false
        } catch (_: Exception) { false }
        if (!exists(clean)) return clean
        for (i in 2..999) { val n = "$clean ($i)"; if (!exists(n)) return n }
        return "$clean ${System.currentTimeMillis()}"
    }

    private fun runFolderDownload(id: String, folderName: String, files: List<Pair<String, Long>>) {
        var saved = 0
        val tree = saveTree()
        // thư mục gốc đã tạo cho lần lấy này (lấy từng phần thì vẫn vào đúng thư mục cũ)
        val base = try {
            folderBase.getOrPut(id) {
                if (tree != null) {
                    val clean = folderName.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim().ifEmpty { "Thư mục" }
                    "tree:" + (DocumentsContract.createDocument(ctx.contentResolver, treeRoot(tree), DocumentsContract.Document.MIME_TYPE_DIR, clean)
                        ?: throw Exception("Không tạo được thư mục"))
                } else uniqueFolder(folderName)
            }
        } catch (e: Exception) {
            toast("Không tạo được thư mục để lưu: ${e.message ?: ""}")
            downloads.remove(id); emitLocal(); TransferService.update(ctx, this); return
        }
        val baseTree: Uri? = if (base.startsWith("tree:") && tree != null) Uri.parse(base.removePrefix("tree:")) else null
        val dirCache = HashMap<String, Uri>()
        val where = if (baseTree != null) saveName() + "/" + displayName(baseTree) else "Download/MSync/$base"
        try {
            val total = files.sumOf { it.second }.coerceAtLeast(1)
            var done = 0L
            downloads[id] = 0f; emitLocal()
            for ((path, size) in files) {
                if (downloadCancel[id] == true) throw InterruptedException()
                val sub = path.substringBeforeLast('/', "")
                val dir: Any = if (baseTree != null && tree != null) {
                    // tạo lần lượt các thư mục con trong cây đã chọn
                    var d: Uri = baseTree; var acc = ""
                    for (seg in sub.split('/').filter { it.isNotEmpty() }) {
                        acc += "/$seg"
                        d = dirCache.getOrPut(acc) { childDir(tree, d, seg) }
                    }
                    d
                } else "Download/MSync/" + base.removePrefix("tree:") + (if (sub.isEmpty()) "" else "/$sub")
                saveOne(id, "?path=" + enc(path), path.substringAfterLast('/'), dir) { got, _ ->
                    downloads[id] = (done + got).toFloat() / total
                }
                try { request("POST", "/api/ack/$id?path=" + enc(path), null) } catch (_: Exception) {}
                done += size; saved++
            }
            emit("toast", JSONObject().put("msg", "Đã lưu $saved file vào $where").put("label", "Mở").put("uri", if (baseTree != null) baseTree.toString() else "downloads"))
        } catch (e: InterruptedException) {
            toast(if (saved > 0) "Đã dừng, đã lưu $saved file" else "Đã hủy tải $folderName")
        } catch (e: Exception) {
            toast("Tải thư mục $folderName dừng ở file thứ ${saved + 1}: ${friendly(e)}")
        } finally {
            downloadCancel.remove(id)
            downloads.remove(id)
            emitLocal(); TransferService.update(ctx, this)
            refresh()
        }
    }

    // ---------- báo ra giao diện ----------
    fun localJson(): JSONObject {
        val ups = JSONArray()
        for (u in uploads) ups.put(JSONObject().put("id", u.id).put("name", u.name).put("size", u.size).put("progress", u.progress.toDouble()).put("status", u.status).put("kind", if (u.text != null) "text" else if (u.files != null) "folder" else "file").put("count", u.files?.size ?: 0))
        val dls = JSONObject()
        for ((k, v) in downloads) dls.put(k, v.toDouble())
        return JSONObject().put("uploads", ups).put("downloads", dls)
    }

    fun overallProgress(): Pair<Int, Int> {
        val n = uploads.size + downloads.size
        val p = (uploads.sumOf { it.progress.toDouble() } + downloads.values.sumOf { maxOf(0f, it).toDouble() })
        return n to (if (n == 0) 0 else (p / n * 100).toInt())
    }

    private fun emitLocal() { emit("local", localJson()) }

    fun toast(msg: String) = emit("toast", JSONObject().put("msg", msg))

    private fun emit(type: String, data: JSONObject) { listener?.invoke(type, data) }
}

object Mime {
    fun of(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
    }
}

object Clip {
    fun copy(ctx: Context, text: String) {
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            val cm = ctx.getSystemService(android.content.ClipboardManager::class.java)
            cm.setPrimaryClip(android.content.ClipData.newPlainText("MSync", text))
        }
    }
}

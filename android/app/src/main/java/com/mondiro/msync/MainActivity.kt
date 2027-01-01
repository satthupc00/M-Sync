package com.mondiro.msync

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject

class MainActivity : ComponentActivity() {

    private lateinit var web: WebView
    private val engine get() = (application as App).engine
    private val updater get() = (application as App).updater
    private var pageReady = false
    private val pendingShare = mutableListOf<Intent>()

    private val pickFiles = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) engine.enqueueUris(uris)
    }
    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) engine.enqueueFolder(uri)
    }
    // chọn thư mục lưu file nhận về (giữ quyền ghi lâu dài)
    private val pickSaveDir = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            try {
                contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
                engine.setSaveTree(uri)
            } catch (_: Exception) { engine.toast("Không dùng được thư mục này, chọn thư mục khác nhé") }
        } else send("save", engine.saveJson())
    }
    private val scanQr = registerForActivityResult(ScanContract()) { r ->
        r.contents?.let { engine.pairFromQr(it) }
    }
    private val askNotif = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
        )
        super.onCreate(savedInstanceState)

        val root = FrameLayout(this).apply { setBackgroundColor(0xFF1F2126.toInt()) }
        web = WebView(this).apply {
            setBackgroundColor(0xFF1F2126.toInt())
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
        }
        root.addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(root)

        // chừa chỗ cho thanh trạng thái, thanh điều hướng, tai thỏ và bàn phím
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, ins ->
            val bars = ins.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = ins.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        val loader = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            textZoom = 100
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.host == "appassets.androidplatform.net") return false
                try { startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: Exception) {}
                return true
            }
        }
        web.addJavascriptInterface(Bridge(), "MSyncNative")
        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")

        engine.listener = { type, data -> send(type, data) }
        updater.listener = { send("update", it) }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("window.onBack ? window.onBack() : false") { r ->
                    if (r != "true") moveTaskToBack(true)
                }
            }
        })

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askNotif.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        handleShare(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShare(intent)
    }

    override fun onStart() { super.onStart(); engine.setForeground(true); engine.refresh() }
    override fun onStop() { super.onStop(); engine.setForeground(false) }

    // nhận file / chữ từ nút Chia sẻ của app khác
    private fun handleShare(i: Intent?) {
        if (i == null) return
        if (i.action != Intent.ACTION_SEND && i.action != Intent.ACTION_SEND_MULTIPLE) return
        if (!pageReady) { pendingShare.add(Intent(i)); i.action = null; return }
        val uris = mutableListOf<Uri>()
        if (i.action == Intent.ACTION_SEND) {
            IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java)?.let { uris.add(it) }
        } else {
            IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java)?.let { uris.addAll(it) }
        }
        if (uris.isEmpty()) i.clipData?.let { cd -> for (k in 0 until cd.itemCount) cd.getItemAt(k).uri?.let { uris.add(it) } }
        if (!engine.paired) {
            engine.toast("Chưa ghép với PC. Quét mã QR trên PC trước nhé.")
        } else if (uris.isNotEmpty()) {
            engine.enqueueUris(uris)
            send("tab", JSONObject().put("tab", "put"))
        } else {
            val t = i.getStringExtra(Intent.EXTRA_TEXT)
            if (!t.isNullOrBlank()) { engine.sendText(t); send("tab", JSONObject().put("tab", "put")) }
        }
        i.action = null
    }

    private fun send(type: String, data: JSONObject) {
        val js = "window.onNative && window.onNative(${JSONObject.quote(type)}, ${data})"
        runOnUiThread { if (pageReady) web.evaluateJavascript(js, null) }
    }

    inner class Bridge {
        @JavascriptInterface fun ready() {
            runOnUiThread {
                pageReady = true
                send("info", JSONObject().put("version", BuildConfig.VERSION_NAME))
                send("conn", engine.connJson())
                engine.lastBox?.let { send("box", it) }
                send("local", engine.localJson())
                send("save", engine.saveJson())
                send("update", updater.state)
                val ps = pendingShare.toList(); pendingShare.clear()
                ps.forEach { handleShare(it) }
            }
        }
        @JavascriptInterface fun pickFiles() { runOnUiThread { try { pickFiles.launch(arrayOf("*/*")) } catch (_: ActivityNotFoundException) {} } }
        @JavascriptInterface fun pickFolder() { runOnUiThread { try { pickFolder.launch(null) } catch (_: ActivityNotFoundException) {} } }
        @JavascriptInterface fun takeFolder(id: String, pathsJson: String) {
            val arr = try { org.json.JSONArray(pathsJson) } catch (_: Exception) { null }
            engine.takeFolder(id, arr?.let { a -> (0 until a.length()).map { a.getString(it) } })
        }
        @JavascriptInterface fun chooseSaveDir() { runOnUiThread { try { pickSaveDir.launch(null) } catch (_: ActivityNotFoundException) {} } }
        @JavascriptInterface fun resetSaveDir() = engine.setSaveTree(null)
        @JavascriptInterface fun setAskSave(v: Boolean) = engine.setAskSave(v)
        @JavascriptInterface fun scanQr() {
            runOnUiThread {
                scanQr.launch(ScanOptions().setPrompt("Hướng camera vào mã QR trên app M Sync của PC").setBeepEnabled(false).setOrientationLocked(false).setDesiredBarcodeFormats(ScanOptions.QR_CODE))
            }
        }
        @JavascriptInterface fun pairManual(addr: String, code: String) = engine.pairManual(addr, code)
        @JavascriptInterface fun unpair() = engine.unpair()
        @JavascriptInterface fun unpairPc(id: String) = engine.unpair(id)
        @JavascriptInterface fun switchPc(id: String) = engine.switchPc(id)
        @JavascriptInterface fun sendText(t: String) = engine.sendText(t)
        @JavascriptInterface fun readClipboard() {
            runOnUiThread {
                val cm = getSystemService(ClipboardManager::class.java)
                val clip = cm.primaryClip
                var text = ""
                var uri: Uri? = null
                if (clip != null && clip.itemCount > 0) {
                    val it = clip.getItemAt(0)
                    uri = it.uri
                    text = it.coerceToText(this@MainActivity)?.toString() ?: ""
                }
                if (uri != null && uri.scheme == "content") { engine.enqueueUris(listOf(uri)); send("clip", JSONObject().put("kind", "file")) }
                else send("clip", JSONObject().put("kind", "text").put("text", text))
            }
        }
        @JavascriptInterface fun take(id: String) = engine.take(id)
        @JavascriptInterface fun takeAll() = engine.takeAll()
        @JavascriptInterface fun removeRemote(id: String) = engine.removeRemote(id)
        @JavascriptInterface fun clearAll(dir: String) = engine.clearAll(dir)
        @JavascriptInterface fun cancelUpload(id: String) = engine.cancelUpload(id)
        @JavascriptInterface fun cancelDownload(id: String) = engine.cancelDownload(id)
        @JavascriptInterface fun checkUpdate() = updater.check()
        @JavascriptInterface fun installUpdate() { runOnUiThread { updater.install(this@MainActivity) } }
        @JavascriptInterface fun openUri(u: String) {
            if (u == "downloads") { openDownloads(); return }
            runOnUiThread {
                try {
                    val uri = Uri.parse(u)
                    val type = contentResolver.getType(uri) ?: "*/*"
                    startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                } catch (_: Exception) { engine.toast("Không có app nào mở được file này") }
            }
        }
        @JavascriptInterface fun openDownloads() {
            runOnUiThread {
                try { startActivity(Intent(android.app.DownloadManager.ACTION_VIEW_DOWNLOADS)) } catch (_: Exception) {}
            }
        }
        @JavascriptInterface fun vibrate() {
            runOnUiThread { web.performHapticFeedback(android.view.HapticFeedbackConstants.VIRTUAL_KEY) }
        }
    }
}

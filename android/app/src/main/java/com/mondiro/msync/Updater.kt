package com.mondiro.msync

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Tự cập nhật: xem bản mới nhất trên GitHub Releases, tải APK và mở trình cài. */
class Updater(private val ctx: Context) {
    var listener: ((JSONObject) -> Unit)? = null
    @Volatile var state: JSONObject = JSONObject().put("state", "idle"); private set
    private val ex = Executors.newSingleThreadExecutor()
    @Volatile private var apkUrl: String? = null
    @Volatile private var latest: String? = null
    @Volatile private var busy = false

    private fun set(j: JSONObject) { state = j; listener?.invoke(j) }

    fun check() {
        if (busy) return
        ex.execute {
            busy = true
            set(JSONObject().put("state", "checking"))
            try {
                val c = (URL("https://api.github.com/repos/$OWNER/$REPO/releases/latest").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000; readTimeout = 10000
                    setRequestProperty("Accept", "application/vnd.github+json")
                    setRequestProperty("User-Agent", "MSync-Android")
                }
                if (c.responseCode != 200) throw Exception("http ${c.responseCode}")
                val j = JSONObject(c.inputStream.bufferedReader().readText()); c.disconnect()
                val tag = j.optString("tag_name").removePrefix("v")
                val assets = j.optJSONArray("assets")
                var url: String? = null
                if (assets != null) for (i in 0 until assets.length()) {
                    val a = assets.getJSONObject(i)
                    if (a.optString("name").endsWith(".apk")) { url = a.optString("browser_download_url"); break }
                }
                latest = tag; apkUrl = url
                if (url != null && newer(tag, BuildConfig.VERSION_NAME)) set(JSONObject().put("state", "available").put("version", tag))
                else set(JSONObject().put("state", "latest"))
            } catch (e: Exception) {
                set(JSONObject().put("state", "error").put("message", e.message ?: ""))
            } finally { busy = false }
        }
    }

    fun install(activity: android.app.Activity) {
        val url = apkUrl ?: return check()
        if (!ctx.packageManager.canRequestPackageInstalls()) {
            set(JSONObject().put("state", "available").put("version", latest).put("needPermission", true))
            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}")))
            return
        }
        if (busy) return
        ex.execute {
            busy = true
            try {
                val dir = File(ctx.cacheDir, "update").apply { mkdirs() }
                val f = File(dir, "MSync-$latest.apk")
                var link = url
                var c: HttpURLConnection
                var hops = 0
                while (true) {
                    c = (URL(link).openConnection() as HttpURLConnection).apply { instanceFollowRedirects = true; connectTimeout = 10000; readTimeout = 30000; setRequestProperty("User-Agent", "MSync-Android") }
                    val rc = c.responseCode
                    if (rc in 300..399 && hops++ < 5) { link = c.getHeaderField("Location"); c.disconnect(); continue }
                    if (rc != 200) throw Exception("http $rc")
                    break
                }
                val total = c.contentLengthLong
                c.inputStream.use { inp -> f.outputStream().use { out ->
                    val buf = ByteArray(1 shl 16); var got = 0L; var last = 0L
                    while (true) {
                        val n = inp.read(buf); if (n < 0) break
                        out.write(buf, 0, n); got += n
                        val now = System.currentTimeMillis()
                        if (now - last > 300 && total > 0) { last = now; set(JSONObject().put("state", "downloading").put("version", latest).put("percent", (got * 100 / total).toInt())) }
                    }
                } }
                c.disconnect()
                set(JSONObject().put("state", "ready").put("version", latest))
                val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f)
                activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (e: Exception) {
                set(JSONObject().put("state", "error").put("message", e.message ?: ""))
            } finally { busy = false }
        }
    }

    companion object {
        const val OWNER = "satthupc00"
        const val REPO = "M-Sync"
        fun newer(a: String, b: String): Boolean {
            val x = a.split(".").map { it.toIntOrNull() ?: 0 }
            val y = b.split(".").map { it.toIntOrNull() ?: 0 }
            for (i in 0 until maxOf(x.size, y.size)) {
                val p = x.getOrElse(i) { 0 }; val q = y.getOrElse(i) { 0 }
                if (p != q) return p > q
            }
            return false
        }
    }
}

package com.mondiro.msync

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/** Giữ app sống khi đang gửi / tải file, kể cả lúc chuyển sang app khác. */
class TransferService : Service() {

    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH, "Chuyển file", NotificationManager.IMPORTANCE_LOW))
        wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "msync:transfer").apply { setReferenceCounted(false); acquire(60 * 60 * 1000L) }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val (n, pct) = App.instance.engine.overallProgress()
        val notif = build(n, pct)
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            else startForeground(ID, notif)
        } catch (_: Exception) { stopSelf() }
        if (n == 0) { stopSelf() }
        return START_NOT_STICKY
    }

    private fun build(n: Int, pct: Int): Notification {
        val pi = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CH)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("M Sync đang chuyển $n món")
            .setContentText("$pct%")
            .setProgress(100, pct, false)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .build()
    }

    override fun onDestroy() {
        try { wake?.release() } catch (_: Exception) {}
        super.onDestroy()
    }

    companion object {
        private const val CH = "transfer"
        private const val ID = 7
        @Volatile private var running = false
        private var lastUpd = 0L

        fun update(ctx: Context, e: Engine) {
            val busy = e.busy()
            val now = System.currentTimeMillis()
            if (busy && (!running || now - lastUpd > 1500)) {
                lastUpd = now
                running = true
                try { ctx.startForegroundService(Intent(ctx, TransferService::class.java)) } catch (_: Exception) {}
            } else if (!busy && running) {
                running = false
                ctx.stopService(Intent(ctx, TransferService::class.java))
            }
        }
    }
}

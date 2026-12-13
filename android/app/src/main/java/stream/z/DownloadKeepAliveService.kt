package stream.z

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Keeps the Android process, CPU, and Wi-Fi socket active under a user-visible
 * `dataSync` foreground service while media downloads run in the background or
 * while the screen is locked.
 */
class DownloadKeepAliveService : Service() {

  companion object {
    const val ACTION_UPDATE = "stream.z.action.DOWNLOAD_KEEPALIVE_UPDATE"
    const val ACTION_STOP = "stream.z.action.DOWNLOAD_KEEPALIVE_STOP"
    const val EXTRA_TITLE = "title"
    const val EXTRA_BODY = "body"
    const val EXTRA_PROGRESS = "progress"
    const val EXTRA_INDETERMINATE = "indeterminate"

    private const val CHANNEL_ID = "streamz-bg-download"
    private const val CHANNEL_NAME = "Background downloads"
    private const val NOTIFICATION_ID = 41009
    private const val MAX_WAKELOCK_MS = 6 * 60 * 60_000L
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null
  private var channelCreated = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      stopCleanly()
      return START_NOT_STICKY
    }

    val title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "Downloading media"
    val body = intent?.getStringExtra(EXTRA_BODY)?.takeIf { it.isNotBlank() } ?: "Keeping download active…"
    val progress = (intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0).coerceIn(0, 100)
    val indeterminate = intent?.getBooleanExtra(EXTRA_INDETERMINATE, progress == 0) ?: (progress == 0)

    ensureChannel()
    val notification = buildNotification(title, body, progress, indeterminate)
    acquireLocks()

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }

    return START_NOT_STICKY
  }

  override fun onDestroy() {
    releaseLocks()
    super.onDestroy()
  }

  private fun stopCleanly() {
    releaseLocks()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    stopSelf()
  }

  private fun ensureChannel() {
    if (channelCreated || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    val channel = NotificationChannel(
      CHANNEL_ID,
      CHANNEL_NAME,
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      setShowBadge(false)
      enableLights(false)
      enableVibration(false)
      setSound(null, null)
    }
    manager.createNotificationChannel(channel)
    channelCreated = true
  }

  private fun buildNotification(
    title: String,
    body: String,
    progress: Int,
    indeterminate: Boolean,
  ): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val piFlags =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
    val pendingIntent = PendingIntent.getActivity(this, 0, openIntent, piFlags)

    val builder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(this, CHANNEL_ID)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(this)
      }

    builder
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(body)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setProgress(100, progress, indeterminate)
      .setContentIntent(pendingIntent)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    }

    return builder.build()
  }

  private fun acquireLocks() {
    runCatching {
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
      if (pm != null && wakeLock == null) {
        wakeLock = pm.newWakeLock(
          PowerManager.PARTIAL_WAKE_LOCK,
          "streamz:DownloadKeepAliveWakeLock",
        ).apply {
          setReferenceCounted(false)
          acquire(MAX_WAKELOCK_MS)
        }
      }
    }
    runCatching {
      val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
      if (wm != null && wifiLock == null) {
        val mode =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
          } else {
            @Suppress("DEPRECATION")
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
          }
        wifiLock = wm.createWifiLock(mode, "streamz:DownloadKeepAliveWifiLock").apply {
          setReferenceCounted(false)
          acquire()
        }
      }
    }
  }

  private fun releaseLocks() {
    runCatching {
      wakeLock?.let { if (it.isHeld) it.release() }
    }
    wakeLock = null
    runCatching {
      wifiLock?.let { if (it.isHeld) it.release() }
    }
    wifiLock = null
  }
}

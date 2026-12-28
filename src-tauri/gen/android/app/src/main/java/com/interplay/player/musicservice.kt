package com.interplay.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat.MediaStyle
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MusicService : Service() {
    companion object {
        const val ACTION_UPDATE = "com.interplay.UPDATE"
        private const val CHANNEL_ID = "interplay_playback"
        private const val NOTIF_ID = 101
        @Volatile var running = false
            private set
    }

    private val main = Handler(Looper.getMainLooper())
    private val artwork = Executors.newSingleThreadExecutor()
    private lateinit var session: MediaSessionCompat
    private lateinit var openApp: PendingIntent
    private lateinit var cpu: PowerManager.WakeLock
    private var title = "INTERPLAY"
    private var artist = ""
    @Volatile private var cover = ""
    private var bitmap: Bitmap? = null
    private var liked = false
    private var playing = false
    private var duration = 0L
    private var position = 0L
    private var speed = 1f
    private var updatedAt = 0L

    override fun onCreate() {
        super.onCreate()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "Воспроизведение", NotificationManager.IMPORTANCE_LOW)
            channel.setShowBadge(false)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        cpu = getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "INTERPLAY:MediaPlayback")
            .apply { setReferenceCounted(false) }
        openApp = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        session = MediaSessionCompat(this, "InterplayMediaSession").apply {
            setSessionActivity(openApp)
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() = dispatch("play")
                override fun onPause() = dispatch("pause")
                override fun onSkipToNext() = dispatch("next")
                override fun onSkipToPrevious() = dispatch("prev")
                override fun onSeekTo(pos: Long) = dispatch("seek", pos.coerceAtLeast(0L))
                override fun onCustomAction(action: String?, extras: android.os.Bundle?) {
                    if (action == "like" || action == "unlike") dispatch(action)
                }
                override fun onStop() {
                    dispatch("pause")
                    stopSelf()
                }
            })
            isActive = true
        }
        running = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            "toggle", "next", "prev", "like", "unlike" -> dispatch(intent.action ?: return START_NOT_STICKY)
            ACTION_UPDATE -> {
                title = intent.getStringExtra("title").orEmpty().ifBlank { "INTERPLAY" }
                artist = intent.getStringExtra("artist").orEmpty()
                liked = intent.getBooleanExtra("liked", false)
                playing = intent.getBooleanExtra("playing", false)
                duration = intent.getLongExtra("durationMs", 0).coerceAtLeast(0L)
                position = intent.getLongExtra("positionMs", 0).coerceAtLeast(0L)
                speed = intent.getFloatExtra("speed", 1f).coerceIn(.25f, 4f)
                updatedAt = SystemClock.elapsedRealtime()
                val url = intent.getStringExtra("cover").orEmpty()
                if (url != cover) {
                    cover = url
                    bitmap = null
                    if (url.startsWith("https://")) loadCover(url)
                }
                updateSession()
                startForeground(NOTIF_ID, notification())
                if (playing) {
                    // Renewed by playback progress, never hold indefinitely after a stalled WebView.
                    cpu.acquire(120_000L)
                } else {
                    // A paused session remains controllable until Stop or task removal.
                    // Waiting for the user does not require keeping the CPU awake.
                    if (cpu.isHeld) cpu.release()
                }
            }
            else -> stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun dispatch(command: String, ms: Long = 0) {
        val web = MainActivity.webViewRef ?: return stopSelf()
        web.post {
            if (web === MainActivity.webViewRef) {
                web.evaluateJavascript("window.__INTERPLAY_MEDIA_ACTION__?.('$command', $ms)", null)
            }
        }
    }

    private fun loadCover(url: String) {
        artwork.execute {
            if (url != cover) return@execute
            val image = runCatching {
                val conn = URL(url).openConnection() as HttpURLConnection
                try {
                    conn.connectTimeout = 4000
                    conn.readTimeout = 5000
                    if (conn.contentLength > 4_000_000) return@runCatching null
                    conn.inputStream.use { stream ->
                        BitmapFactory.decodeStream(stream, null, BitmapFactory.Options().apply { inSampleSize = 2 })
                    }
                } finally {
                    conn.disconnect()
                }
            }.getOrNull() ?: return@execute
            main.post {
                if (url != cover || !running) return@post
                bitmap = image
                updateSession()
                startForeground(NOTIF_ID, notification())
            }
        }
    }

    private val heartIcon get() = if (liked) R.drawable.ic_liked else R.drawable.ic_like

    private fun updateSession() {
        PlayerWidget.refresh(this, title, artist, bitmap, playing, true)
        val meta = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, artist)
        if (duration > 0) meta.putLong(MediaMetadataCompat.METADATA_KEY_DURATION, duration)
        bitmap?.let { meta.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it) }
        session.setMetadata(meta.build())
        var actions = PlaybackStateCompat.ACTION_PLAY or PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or PlaybackStateCompat.ACTION_STOP
        if (duration > 0) actions = actions or PlaybackStateCompat.ACTION_SEEK_TO
        val state = if (playing) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        session.setPlaybackState(PlaybackStateCompat.Builder().setActions(actions)
            .addCustomAction("unlike", "Убрать из лайкнутых", R.drawable.ic_unlike)
            .addCustomAction("like", "Добавить в лайкнутые", heartIcon)
            .setState(state, position, if (playing) speed else 0f, updatedAt).build())
    }

    private fun action(name: String) = PendingIntent.getService(this, 0,
        Intent(this, MusicService::class.java).setAction(name),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun notification(): Notification {
        val icon = if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_playback)
            .setContentTitle(title).setContentText(artist).setLargeIcon(bitmap)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setContentIntent(openApp).setOnlyAlertOnce(true).setSilent(true).setShowWhen(false)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC).setOngoing(true)
            .addAction(R.drawable.ic_unlike, "Убрать из лайкнутых", action("unlike"))
            .addAction(android.R.drawable.ic_media_previous, "Назад", action("prev"))
            .addAction(icon, if (playing) "Пауза" else "Играть", action("toggle"))
            .addAction(android.R.drawable.ic_media_next, "Вперёд", action("next"))
            .addAction(heartIcon, "Добавить в лайкнутые", action("like"))
            .setStyle(MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(1, 2, 3))
            .build()
    }

    override fun onDestroy() {
        running = false
        PlayerWidget.refresh(this)
        cover = ""
        artwork.shutdownNow()
        main.removeCallbacksAndMessages(null)
        if (cpu.isHeld) cpu.release()
        session.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}

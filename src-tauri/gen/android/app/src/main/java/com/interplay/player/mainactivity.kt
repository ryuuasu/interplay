package com.interplay.player

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : TauriActivity() {

    companion object {
        @Volatile
        var webViewRef: WebView? = null
    }

    private var appWebView: WebView? = null
    @Volatile private var safeInsets = "0,0,0,0"
    private var playing = false
    private var hidden = false
    private var lastHapticAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        val transparent = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = transparent, navigationBarStyle = transparent)
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    101
                )
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = appWebView
                if (wv == null) {
                    moveTaskToBack(true)
                    return
                }
                wv.evaluateJavascript("window.__INTERPLAY_ANDROID_BACK__ ? window.__INTERPLAY_ANDROID_BACK__() : 'minimize'") { res ->
                    if (res?.contains("minimize") == true) {
                        moveTaskToBack(true)
                    }
                }
            }
        })
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        appWebView = webView
        webViewRef = webView
        webView.settings.apply {
            allowFileAccess = false
            mediaPlaybackRequiresUserGesture = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        webView.addJavascriptInterface(AndroidMediaBridge(), "AndroidMedia")
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val density = view.resources.displayMetrics.density
            val next = listOf(bars.top, bars.right, bars.bottom, bars.left).joinToString(",") { (it / density).toString() }
            if (next != safeInsets) {
                safeInsets = next
                webView.evaluateJavascript("window.__INTERPLAY_INSETS__?.('$next')", null)
            }
            ViewCompat.onApplyWindowInsets(view, insets)
        }
        webView.post { ViewCompat.requestApplyInsets(webView) }
    }

    override fun onPause() {
        hidden = true
        super.onPause()
        // Wry pauses this WebView. A paused or switching track still needs
        // its JS command handler for play, seek and skip from the media session.
        if (playing || MusicService.running) appWebView?.onResume()
    }

    override fun onResume() {
        hidden = false
        super.onResume()
    }

    override fun onDestroy() {
        stopVkReader()
        if (webViewRef === appWebView) {
            stopService(Intent(this, MusicService::class.java))
            webViewRef = null
        }
        appWebView = null
        super.onDestroy()
    }

    private fun installError(message: String) {
        android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_LONG).show()
        appWebView?.evaluateJavascript("window.interplayInstallError?.(${org.json.JSONObject.quote(message)})", null)
    }

    private var exportData: ByteArray? = null
    private val createDocument = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val bytes = exportData
        exportData = null
        val uri = result.data?.data
        if (result.resultCode == RESULT_OK && uri != null && bytes != null) {
            Thread {
                val ok = runCatching {
                    requireNotNull(contentResolver.openOutputStream(uri)).use { it.write(bytes) }
                }.isSuccess
                runOnUiThread {
                    android.widget.Toast.makeText(this, if (ok) "Файл сохранён" else "Ошибка записи", android.widget.Toast.LENGTH_SHORT).show()
                }
            }.start()
        }
    }

    private val installPermission = registerForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()
    ) {
        if (Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls()) {
            openInstaller()
        } else installError("Android не разрешил установку из INTERPLAY")
    }

    @Suppress("DEPRECATION")
    private fun openInstaller() {
        try {
            val root = java.io.File(cacheDir, "updates").canonicalFile
            val apk = java.io.File(root, "INTERPLAY.apk")
            if (!apk.isFile || apk.canonicalFile != apk || !apk.canRead()) {
                return installError("Файл обновления недоступен. Повторите загрузку")
            }
            val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
            val candidate = packageManager.getPackageArchiveInfo(apk.path, flags)
                ?: return installError("Android не смог прочитать APK")
            val installed = packageManager.getPackageInfo(packageName, flags)
            if (candidate.packageName != packageName || candidate.versionCode <= installed.versionCode) {
                return installError("APK не подходит для обновления этой версии")
            }
            fun signers(info: android.content.pm.PackageInfo) =
                if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners?.toSet()
                else info.signatures?.toSet()
            val signatures = signers(candidate)
            if (signatures.isNullOrEmpty() || signatures != signers(installed)) {
                return installError("Подпись APK отличается от установленного приложения")
            }
            if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
                installPermission.launch(Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    android.net.Uri.parse("package:$packageName")))
                return
            }
            val uri = androidx.core.content.FileProvider.getUriForFile(this, "$packageName.fileprovider", apk)
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            intent.clipData = android.content.ClipData.newRawUri("INTERPLAY", uri)
            try {
                startActivity(intent)
            } catch (_: android.content.ActivityNotFoundException) {
                startActivity(intent.setAction(Intent.ACTION_INSTALL_PACKAGE).setData(uri))
            }
        } catch (_: android.content.ActivityNotFoundException) {
            installError("Системный установщик недоступен")
        } catch (_: SecurityException) {
            installError("Android запретил запуск установщика")
        } catch (e: Exception) {
            android.util.Log.e("INTERPLAY", "Installer failed", e)
            installError("Ошибка передачи APK установщику (${e.javaClass.simpleName})")
        }
    }

    private var vkReader: WebView? = null
    @Volatile private var vkData = ""

    private fun stopVkReader() {
        vkReader?.let {
            (it.parent as? android.view.ViewGroup)?.removeView(it)
            it.stopLoading()
            it.destroy()
        }
        vkReader = null
    }

    // No application IPC or JavascriptInterface is exposed to the external page.
    private fun readVk(url: String) {
        stopVkReader()
        if (isFinishing || isDestroyed) return
        val reader = WebView(this)
        vkReader = reader
        reader.alpha = 0f
        reader.importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        reader.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = true
            userAgentString = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36"
        }
        reader.webViewClient = object : android.webkit.WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean =
                !request.url.toString().startsWith("https://vk.ru/music/playlist/")
        }
        val parent = findViewById<android.view.ViewGroup>(android.R.id.content)
        val scale = resources.displayMetrics.density
        parent.addView(reader, 0, android.view.ViewGroup.LayoutParams((1220*scale).toInt(), (840*scale).toInt()))
        val script = resources.openRawResource(R.raw.vk_playlist).bufferedReader().use { it.readText() }
        var lastProgress = android.os.SystemClock.elapsedRealtime()
        var bestCount = 0
        var bestExpected = 0
        val poll = object : Runnable {
            override fun run() {
                if (vkReader !== reader) return
                val now = android.os.SystemClock.elapsedRealtime()
                if (now - lastProgress > 26_000L) { stopVkReader(); return }
                reader.evaluateJavascript(script) { result ->
                    if (vkReader !== reader || result == null || !result.startsWith("{") || result.length > 8000000) return@evaluateJavascript
                    val snapshot = runCatching { org.json.JSONObject(result) }.getOrNull() ?: return@evaluateJavascript
                    val count = snapshot.optJSONArray("tracks")?.length() ?: 0
                    val complete = snapshot.optBoolean("complete")
                    val expected = snapshot.optInt("expected", 0)
                    if (count > bestCount || (count > 0 && count == bestCount && (complete || (expected > 0 && bestExpected == 0)))) {
                        if (count > bestCount) lastProgress = android.os.SystemClock.elapsedRealtime()
                        bestCount = count
                        bestExpected = expected
                        vkData = result
                    }
                    if (complete && count > 0 && count >= bestCount) stopVkReader()
                }
                reader.postDelayed(this, 450)
            }
        }
        reader.loadUrl(url)
        reader.postDelayed(poll, 650)
    }

    private fun systemTapEnabled(): Boolean =
        Settings.System.getInt(contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1) != 0

    @Suppress("DEPRECATION")
    private fun tapVibrator(): Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
        getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

    @Suppress("DEPRECATION")
    private fun performTapHaptic(vibrator: Vibrator) {
        val view = appWebView ?: return
        if (!view.isShown || !view.hasWindowFocus() || !view.isHapticFeedbackEnabled || !systemTapEnabled()) return
        val now = SystemClock.uptimeMillis()
        if (now - lastHapticAt < 55L) return
        lastHapticAt = now

        // The system gesture respects its haptic preferences and device tuning.
        if (view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)) return

        // A tablet can have a vibrator but no system click pattern; use it once if available.
        runCatching {
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).build()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val effect = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
                } else {
                    VibrationEffect.createOneShot(18L, VibrationEffect.DEFAULT_AMPLITUDE)
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH))
                } else vibrator.vibrate(effect, attributes)
            } else vibrator.vibrate(18L, attributes)
        }
    }

    inner class AndroidMediaBridge {
        @JavascriptInterface
        fun tapHaptic(): Boolean {
            if (!systemTapEnabled()) return false
            val vibrator = tapVibrator() ?: return false
            if (!vibrator.hasVibrator()) return false
            runOnUiThread { performTapHaptic(vibrator) }
            return true
        }

        @JavascriptInterface
        fun startVkImport(url: String) {
            vkData = ""
            if (Regex("https://vk[.]ru/music/playlist/-?[0-9]+_[0-9]+(_[A-Za-z0-9_-]{1,128})?").matches(url))
                runOnUiThread { readVk(url) }
        }

        @JavascriptInterface
        fun vkResult(): String = vkData

        @JavascriptInterface
        fun endVkImport() = runOnUiThread { stopVkReader(); vkData = "" }

        @JavascriptInterface
        fun saveStudioFile(name: String, data: String) {
            if (name !in listOf("INTERPLAY-library.json","INTERPLAY-playlist.json","INTERPLAY-Wrapped.png") || data.length > 8388608) return
            val bytes = runCatching { android.util.Base64.decode(data, android.util.Base64.DEFAULT) }.getOrNull() ?: return
            runOnUiThread {
                if (exportData != null) return@runOnUiThread
                exportData = bytes
                val type = if (name.endsWith(".png")) "image/png" else "application/json"
                runCatching { createDocument.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name)) }
                    .onFailure { exportData = null }
            }
        }

        @JavascriptInterface
        fun installUpdate() { runOnUiThread { openInstaller() } }

        @JavascriptInterface
        fun fileDuration(id: String): Int {
            if (!Regex("[a-f0-9]{64}[.](mp3|wav|flac|ogg|m4a|aac)").matches(id)) return 0
            val reader = android.media.MediaMetadataRetriever()
            return try {
                val file = java.io.File(dataDir, "downloads/music/$id")
                if (!file.isFile || file.canonicalFile != file.absoluteFile) return 0
                reader.setDataSource(file.path)
                val ms = reader.extractMetadata(android.media.MediaMetadataRetriever.METADATA_KEY_DURATION)
                    ?.toLongOrNull() ?: return 0
                ((ms + 500) / 1000).toInt()
            } catch (_: Exception) { 0 }
            finally { runCatching { reader.release() } }
        }

        @JavascriptInterface
        fun insets(): String = safeInsets

        @JavascriptInterface
        fun updateMedia(
            title: String,
            artist: String,
            coverUrl: String,
            isPlaying: Boolean,
            durationMs: Long,
            positionMs: Long,
            speed: Double,
            liked: Boolean
        ) {
            val intent = Intent(this@MainActivity, MusicService::class.java).apply {
                action = MusicService.ACTION_UPDATE
                putExtra("title", title)
                putExtra("artist", artist)
                putExtra("cover", coverUrl.takeIf { it.startsWith("https://") && it.length <= 4096 } ?: "")
                putExtra("liked", liked)
                putExtra("playing", isPlaying)
                putExtra("durationMs", durationMs)
                putExtra("positionMs", positionMs)
                putExtra("speed", speed.toFloat())
            }
            runOnUiThread {
                if (isDestroyed || isFinishing || webViewRef !== appWebView) return@runOnUiThread
                playing = isPlaying
                if (hidden && (isPlaying || MusicService.running)) appWebView?.onResume()
                if (!isPlaying && !MusicService.running) return@runOnUiThread
                try {
                    if (isPlaying && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        startForegroundService(intent)
                    } else {
                        startService(intent)
                    }
                } catch (e: IllegalStateException) {
                    android.util.Log.w("INTERPLAY", "Background service start restricted", e)
                }
            }
        }
    }
}

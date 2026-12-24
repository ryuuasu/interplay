package com.interplay.player

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.widget.RemoteViews

class PlayerWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        render(context, manager, ids)
    }

    companion object {
        private var title = "INTERPLAY"
        private var artist = "Открыть"
        private var art: Bitmap? = null
        private var playing = false
        private var active = false

        fun refresh(context: Context, song: String = "INTERPLAY", by: String = "Открыть",
                    image: Bitmap? = null, play: Boolean = false, running: Boolean = false) {
            if (title == song && artist == by && playing == play && active == running && art === image) return
            title = song
            artist = by
            playing = play
            art = image
            active = running
            val manager = AppWidgetManager.getInstance(context)
            render(context, manager, manager.getAppWidgetIds(ComponentName(context, PlayerWidget::class.java)))
        }

        private fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
            if (ids.isEmpty()) return
            val views = RemoteViews(context.packageName, R.layout.player_widget)
            val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), flags)
            views.setOnClickPendingIntent(R.id.widget_root, open)
            views.setTextViewText(R.id.widget_title, title)
            views.setTextViewText(R.id.widget_artist, artist)
            art?.let { views.setImageViewBitmap(R.id.widget_art, Bitmap.createScaledBitmap(it, 128, 128, true)) }
                ?: views.setImageViewResource(R.id.widget_art, R.mipmap.ic_launcher)
            views.setImageViewResource(R.id.widget_play, if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play)
            views.setContentDescription(R.id.widget_play, if (playing) "Пауза" else "Играть")
            for ((id, action) in mapOf(R.id.widget_previous to "prev", R.id.widget_play to "toggle", R.id.widget_next to "next")) {
                val control = if (active) PendingIntent.getService(context, id, Intent(context, MusicService::class.java).setAction(action), flags) else open
                views.setOnClickPendingIntent(id, control)
            }
            manager.updateAppWidget(ids, views)
        }
    }
}

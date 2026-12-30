package app.getitdone.widget

import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/** "The next few": the app has the rest. */
private const val MOST = 20

/** The widget's list. It scrolls, so it works at any size of widget or text. */
class TaskRows : RemoteViewsService() {
  override fun onGetViewFactory(intent: Intent) = object : RemoteViewsFactory {
    private var entries = emptyList<Entry>()
    private var now = 0L

    override fun onCreate() = Unit
    override fun onDestroy() = Unit
    override fun onDataSetChanged() {
      now = System.currentTimeMillis()
      entries = Snapshot.load(applicationContext).entries.take(MOST)
    }

    override fun getCount() = entries.size
    override fun getItemId(position: Int) = entries.getOrNull(position)?.id.hashCode().toLong()
    override fun hasStableIds() = true
    override fun getViewTypeCount() = 1
    override fun getLoadingView(): RemoteViews? = null

    override fun getViewAt(position: Int) = RemoteViews(packageName, R.layout.widget_row).apply {
      val entry = entries.getOrNull(position) ?: return@apply
      val late = entry.isLate(now)
      val time = entry.time(applicationContext, now)
      setTextViewText(R.id.widget_title, entry.title ?: getString(R.string.widget_hidden))
      // Two views, as a colour set from here wouldn't follow the dark theme
      setTextViewText(R.id.widget_due, time)
      setTextViewText(R.id.widget_late, getString(R.string.widget_overdue, time))
      setViewVisibility(R.id.widget_due, if (late) View.GONE else View.VISIBLE)
      setViewVisibility(R.id.widget_late, if (late) View.VISIBLE else View.GONE)
      setOnClickFillInIntent(R.id.widget_row, Intent().setData(Uri.parse("getitdone://task/${Uri.encode(entry.id)}")))
    }
  }
}

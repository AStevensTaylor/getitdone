package app.getitdone.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/** "The next few": the app has the rest. */
private const val MOST = 20

internal fun Snapshot.next() = entries.take(MOST)
internal fun Entry.rowId() = id.hashCode().toLong()

internal fun Entry.row(context: Context, now: Long) = RemoteViews(context.packageName, R.layout.widget_row).apply {
  val late = isLate(now)
  val time = time(context, now)
  setTextViewText(R.id.widget_title, title ?: context.getString(R.string.widget_hidden))
  // Two views, as a colour set from here wouldn't follow the dark theme
  setTextViewText(R.id.widget_due, time)
  setTextViewText(R.id.widget_late, context.getString(R.string.widget_overdue, time))
  setViewVisibility(R.id.widget_due, if (late) View.GONE else View.VISIBLE)
  setViewVisibility(R.id.widget_late, if (late) View.VISIBLE else View.GONE)
  setOnClickFillInIntent(R.id.widget_row, Intent().setData(Uri.parse("getitdone://task/${Uri.encode(id)}")))
}

/** The rows for phones before Android 12, which fetch them from here. */
class TaskRows : RemoteViewsService() {
  override fun onGetViewFactory(intent: Intent) = object : RemoteViewsFactory {
    private var entries = emptyList<Entry>()
    private var now = 0L

    override fun onCreate() = Unit
    override fun onDestroy() = Unit
    override fun onDataSetChanged() {
      now = System.currentTimeMillis()
      entries = Snapshot.load(applicationContext).next()
    }

    override fun getCount() = entries.size
    override fun getItemId(position: Int) = entries.getOrNull(position)?.rowId() ?: 0
    override fun hasStableIds() = true
    override fun getViewTypeCount() = 1
    override fun getLoadingView(): RemoteViews? = null
    override fun getViewAt(position: Int) = entries.getOrNull(position)?.row(applicationContext, now) ?: RemoteViews(packageName, R.layout.widget_row)
  }
}

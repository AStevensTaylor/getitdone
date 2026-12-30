package app.getitdone.widget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.view.View
import android.widget.RemoteViews

private const val REFRESH = "app.getitdone.widget.REFRESH"
/** The shortest that Android allows without the permission for exact alarms. */
private const val WINDOW = 10 * 60_000L

/** The next few tasks, on the home screen. */
class TaskWidget : AppWidgetProvider() {
  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    when (intent.action) {
      REFRESH, Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_LOCALE_CHANGED -> refresh(context)
    }
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = refresh(context)

  override fun onDisabled(context: Context) = alarms(context).cancel(alarm(context))

  companion object {
    fun refresh(context: Context) {
      val manager = AppWidgetManager.getInstance(context) ?: return
      val ids = manager.getAppWidgetIds(ComponentName(context, TaskWidget::class.java))
      if (ids.isEmpty()) return
      val snapshot = Snapshot.load(context)
      for (id in ids) manager.updateAppWidget(id, draw(context, id, snapshot))
      if (Build.VERSION.SDK_INT < 31) manager.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
      // It doesn't wake the phone: nobody is looking then
      if (snapshot.connected) alarms(context).setWindow(AlarmManager.RTC, snapshot.nextChange(System.currentTimeMillis()), WINDOW, alarm(context))
    }

    private fun draw(context: Context, id: Int, snapshot: Snapshot) = RemoteViews(context.packageName, R.layout.widget).apply {
      val left = snapshot.leftToday()
      setTextViewText(R.id.widget_left, when {
        !snapshot.connected -> context.getString(R.string.widget_name)
        left == 0 -> context.getString(R.string.widget_none_left)
        else -> context.getString(R.string.widget_left, left)
      })
      setTextViewText(R.id.widget_empty, context.getString(if (snapshot.connected) R.string.widget_empty else R.string.widget_not_connected))
      setViewVisibility(R.id.widget_add, if (snapshot.connected) View.VISIBLE else View.GONE)

      val home = PendingIntent.getActivity(context, 0, context.packageManager.getLaunchIntentForPackage(context.packageName)!!, PendingIntent.FLAG_IMMUTABLE)
      setOnClickPendingIntent(android.R.id.background, home)
      setOnClickPendingIntent(R.id.widget_add, PendingIntent.getActivity(context, 1, open(context).setData(Uri.parse("getitdone://add")), PendingIntent.FLAG_IMMUTABLE))

      if (Build.VERSION.SDK_INT >= 31) {
        // Sent together with the rest. Fetched separately, an older heading can end up over newer rows.
        val now = System.currentTimeMillis()
        val rows = RemoteViews.RemoteCollectionItems.Builder().setHasStableIds(true).setViewTypeCount(1)
        for (entry in snapshot.next()) rows.addItem(entry.rowId(), entry.row(context, now))
        setRemoteAdapter(R.id.widget_list, rows.build())
      } else {
        setRemoteAdapter(R.id.widget_list, Intent(context, TaskRows::class.java).setData(Uri.parse("widget:$id")))
      }
      setEmptyView(R.id.widget_list, R.id.widget_empty)
      // Each row fills in its own task, so this one has to be mutable. It names its activity, so it can't go elsewhere.
      val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      setPendingIntentTemplate(R.id.widget_list, PendingIntent.getActivity(context, 2, open(context), PendingIntent.FLAG_UPDATE_CURRENT or mutable))
    }

    private fun open(context: Context) =
      Intent(Intent.ACTION_VIEW).setClassName(context, "app.getitdone.incoming.IncomingActivity").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun alarms(context: Context) = context.getSystemService(AlarmManager::class.java)
    private fun alarm(context: Context) = PendingIntent.getBroadcast(context, 0, Intent(context, TaskWidget::class.java).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE)
  }
}

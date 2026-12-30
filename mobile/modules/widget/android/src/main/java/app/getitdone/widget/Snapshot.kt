package app.getitdone.widget

import android.content.Context
import android.text.format.DateUtils
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.abs

/** `due` is null for a task to do any time, and `title` when names are kept off the home screen. */
internal class Entry(val id: String, val title: String?, val due: Long?) {
  fun isLate(now: Long) = due != null && due <= now

  /** Always with the day, never "today", as nothing redraws the widget at exactly midnight. */
  fun time(context: Context, now: Long): String {
    if (due == null) return context.getString(R.string.widget_any_time)
    val day = if (abs(due - now) < 6 * DateUtils.DAY_IN_MILLIS) DateUtils.FORMAT_SHOW_WEEKDAY or DateUtils.FORMAT_ABBREV_WEEKDAY else DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_NO_YEAR
    return DateUtils.formatDateTime(context, due, day or DateUtils.FORMAT_SHOW_TIME)
  }
}

/** What the app last knew, in the order to show it. */
internal class Snapshot(val connected: Boolean, val entries: List<Entry>) {
  /** Overdue ones included. */
  fun leftToday(): Int = midnight().let { end -> entries.count { it.due != null && it.due < end } }

  /** When the widget will next be out of date. */
  fun nextChange(now: Long): Long = minOf(midnight(), entries.mapNotNull { it.due }.filter { it > now }.minOrNull() ?: Long.MAX_VALUE)

  private fun midnight() = LocalDate.now().plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()

  companion object {
    private fun prefs(context: Context) = context.getSharedPreferences("widget", Context.MODE_PRIVATE)
    fun save(context: Context, json: String) = prefs(context).edit().putString("snapshot", json).commit()

    fun load(context: Context): Snapshot {
      val json = JSONObject(prefs(context).getString("snapshot", null) ?: "{}")
      val tasks = json.optJSONArray("tasks") ?: return Snapshot(false, emptyList())
      return Snapshot(true, List(tasks.length()) { i ->
        tasks.getJSONObject(i).run { Entry(getString("id"), if (isNull("title")) null else getString("title"), if (isNull("due")) null else getLong("due")) }
      })
    }
  }
}

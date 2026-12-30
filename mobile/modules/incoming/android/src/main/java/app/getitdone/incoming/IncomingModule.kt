package app.getitdone.incoming

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.File

/** What came in last and hasn't been dealt with. It's kept on disk, as the app may not be connected to a server yet. */
internal class Inbox(private val context: Context) {
  private val prefs = context.getSharedPreferences("incoming", Context.MODE_PRIVATE)
  private val folder = File(context.filesDir, "incoming")

  fun newFile(name: String) = File(folder.apply { mkdirs() }, name)

  @Synchronized
  fun put(item: JSONObject) {
    // Something shared is worth more than a page to open, which can be asked for again
    if (item.getString("page") != "share" && read()?.getString("page") == "share") return
    // Only the last one is kept, so the picture of one before it isn't needed
    val picture = item.optJSONObject("picture")?.getString("file")
    folder.listFiles()?.filter { it.name != picture && (it.extension == "jpg" || it.lastModified() < System.currentTimeMillis() - 3_600_000) }?.forEach { it.delete() }
    prefs.edit().putString("item", item.toString()).commit()
    onPut?.invoke()
  }

  fun peek(): Map<String, Any?>? = read()?.let { describe(it, folder) }

  @Synchronized
  fun take(): Map<String, Any?>? {
    val item = read() ?: return null
    prefs.edit().remove("item").commit()
    // Android clears the cache by itself, so a picture that's never used doesn't stay
    val shared = File(context.cacheDir, "shared").apply { mkdirs() }
    item.optJSONObject("picture")?.getString("file")?.let { File(folder, it).renameTo(File(shared, it)) }
    return describe(item, shared)
  }

  private fun read() = prefs.getString("item", null)?.let { JSONObject(it) }

  private fun describe(item: JSONObject, place: File): Map<String, Any?> = buildMap {
    for (key in item.keys()) if (key != "picture") put(key, item.getString(key))
    item.optJSONObject("picture")?.let {
      put("picture", mapOf(
        "uri" to "file://${File(place, it.getString("file")).path}", "fileName" to it.getString("fileName"), "mimeType" to it.getString("mimeType"),
        "width" to it.getInt("width"), "height" to it.getInt("height"),
      ))
    }
  }

  companion object {
    /** Tells the app, if it's running. */
    @Volatile var onPut: (() -> Unit)? = null
  }
}

class IncomingModule : Module() {
  private val inbox by lazy { Inbox(requireNotNull(appContext.reactContext)) }

  override fun definition() = ModuleDefinition {
    Name("Incoming")
    Events("incoming")
    OnStartObserving { Inbox.onPut = { sendEvent("incoming") } }
    OnStopObserving { Inbox.onPut = null }
    Function("peek") { inbox.peek() }
    Function("take") { inbox.take() }
  }
}

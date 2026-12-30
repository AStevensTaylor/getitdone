package app.getitdone.incoming

import android.app.Activity
import android.content.ContentResolver
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ProgressBar
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.concurrent.thread
import kotlin.math.max

/** Larger than any camera's pictures, and small enough to copy. */
private const val MOST_BYTES = 60_000_000L
/** The same as in Camera.tsx. */
private const val LONG_SIDE = 1600
private const val QUALITY = 88
/** The app cuts it to what fits, and says so. This only keeps something enormous out. */
private const val MOST_TEXT = 10_000

private class Unusable(message: String) : Exception(message)

/**
 * Takes what other apps share, and getitdone:// links. It keeps what it needs, opens the app and goes away, so the app
 * itself is never started with something that Android could hand it again later. Other apps can start this with
 * anything they like, so nothing here may do more than open a page.
 */
class IncomingActivity : Activity() {
  private val inbox by lazy { Inbox(applicationContext) }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val intent = intent
    if (intent.action != Intent.ACTION_SEND) return done(link(intent.data))
    setContentView(FrameLayout(this).apply { addView(ProgressBar(context), FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER)) })
    // Copied now, as the permission to read it ends with this activity
    thread {
      val item = try {
        share(intent)
      } catch (e: Unusable) {
        item("share").put("problem", e.message)
      } catch (e: Exception) {
        item("share").put("problem", "What you shared couldn't be read.")
      } catch (e: OutOfMemoryError) {
        item("share").put("problem", "That picture is too big.")
      }
      runOnUiThread { if (!isFinishing && !isDestroyed) done(item) }
    }
  }

  private fun done(item: JSONObject?) {
    if (item != null) inbox.put(item)
    startActivity(packageManager.getLaunchIntentForPackage(packageName))
    finish()
  }

  private fun item(page: String) = JSONObject().put("id", UUID.randomUUID().toString()).put("page", page)

  /** The page to open, or null for wherever the app was. */
  private fun link(uri: Uri?): JSONObject? {
    val id = uri?.lastPathSegment
    return when {
      uri?.host == "add" -> item("add")
      uri?.host == "task" && id != null && Regex("[A-Za-z0-9-]{1,64}").matches(id) -> item("task").put("taskId", id)
      else -> null
    }
  }

  private fun share(intent: Intent): JSONObject {
    val item = item("share")
    val body = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.take(MOST_TEXT)?.toString()?.trim().orEmpty()
    val subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.take(MOST_TEXT)?.toString()?.trim().orEmpty()
    val text = if (body.contains(subject)) body else "$subject\n$body".trim()
    if (text.isNotEmpty()) item.put("text", text)

    if (intent.type?.startsWith("image/") == true) {
      try {
        item.put("picture", picture(stream(intent) ?: throw IOException("No picture")))
      } catch (e: Unusable) {
        item.put("problem", e.message)
      } catch (e: Exception) {
        // Android's own errors say nothing that helps
        item.put("problem", "That picture couldn't be read.")
      }
    } else if (text.isEmpty()) {
      throw Unusable("There was no text or picture in what you shared.")
    }
    return item
  }

  private fun stream(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)

  private fun picture(uri: Uri): JSONObject {
    // "10@authority" means the same provider for another user
    val authority = uri.authority?.substringAfterLast('@')
    if (uri.scheme != ContentResolver.SCHEME_CONTENT || authority == null || authority in ownProviders()) throw Unusable("That picture couldn't be read.")
    val copy = inbox.newFile("${UUID.randomUUID()}.tmp")
    try {
      copy(uri, copy)
      return shrink(copy).put("fileName", nameOf(uri))
    } finally {
      copy.delete()
    }
  }

  /** The app can read its own files, so nobody else may point it at them. */
  private fun ownProviders(): List<String> =
    packageManager.getPackageInfo(packageName, PackageManager.GET_PROVIDERS).providers.orEmpty().flatMap { it.authority.orEmpty().split(';') }

  private fun copy(from: Uri, to: File) {
    val input = contentResolver.openInputStream(from) ?: throw IOException("Nothing there")
    input.use {
      to.outputStream().use { out ->
        val buffer = ByteArray(64 * 1024)
        var size = 0L
        while (true) {
          // They've gone back, so it isn't wanted
          if (isFinishing || isDestroyed) throw IOException("Closed")
          val n = input.read(buffer)
          if (n < 0) break
          size += n
          if (size > MOST_BYTES) throw Unusable("That picture is too big.")
          out.write(buffer, 0, n)
        }
      }
    }
  }

  /** Read at the size it's needed, so a huge one doesn't fill the memory. Writing it again drops its location and other details. */
  private fun shrink(file: File): JSONObject {
    val about = JSONObject()
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
      val (width, height) = info.size.width to info.size.height
      about.put("width", width).put("height", height).put("mimeType", info.mimeType)
      val scale = LONG_SIDE.toDouble() / max(width, height)
      if (scale < 1) decoder.setTargetSize(max(1, (width * scale).toInt()), max(1, (height * scale).toInt()))
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    val name = "${UUID.randomUUID()}.jpg"
    inbox.newFile(name).outputStream().use { if (!bitmap.compress(Bitmap.CompressFormat.JPEG, QUALITY, it)) throw IOException("Not written") }
    return about.put("file", name)
  }

  private fun nameOf(uri: Uri): String = try {
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
  } catch (e: Exception) {
    null
  }.orEmpty().take(200)
}

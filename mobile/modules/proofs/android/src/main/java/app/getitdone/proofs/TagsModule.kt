package app.getitdone.proofs

import android.app.Activity
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest

private const val KINDS = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V or NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK

/** Reads which NFC tag the phone is held to. Only while asked to: tags do nothing to the app otherwise. */
class TagsModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var waiting: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("Tags")

    /** Wait for a tag. Resolves to its `id`, to a `problem`, or to neither when `stop` was called. */
    AsyncFunction("read") { promise: Promise ->
      main.post { read(promise) }
    }

    AsyncFunction("stop") {
      main.post {
        // After a tag was found, it turns itself off
        if (waiting != null) {
          finish(emptyMap())
          turnOff()
        }
      }
    }

    OnActivityDestroys { main.post { finish(emptyMap()) } }
  }

  private fun read(promise: Promise) {
    finish(emptyMap())
    val activity = appContext.currentActivity
    val adapter = activity?.let { NfcAdapter.getDefaultAdapter(it) }
    if (adapter == null) return promise.resolve(mapOf("problem" to "missing"))
    if (!adapter.isEnabled) return promise.resolve(mapOf("problem" to "off"))
    waiting = promise
    main.removeCallbacksAndMessages(OFF)
    adapter.enableReaderMode(activity, { tag -> main.post { found(tag) } }, KINDS, null)
  }

  private fun found(tag: Tag) {
    if (waiting == null) return
    // Phones and bank cards make up a new number each time, which always starts like this
    if (tag.id.size == 4 && tag.id[0] == 0x08.toByte()) finish(mapOf("problem" to "changes"))
    else finish(mapOf("id" to MessageDigest.getInstance("SHA-256").digest(tag.id).joinToString("") { "%02x".format(it) }))
    // If it stopped now, Android would find the tag still there and open whatever is stored on it
    main.postAtTime({ turnOff() }, OFF, SystemClock.uptimeMillis() + 2_000)
  }

  private fun finish(result: Map<String, String>) {
    waiting?.resolve(result)
    waiting = null
  }

  private fun turnOff() {
    val activity: Activity = appContext.currentActivity ?: return
    if (waiting == null && !activity.isDestroyed) NfcAdapter.getDefaultAdapter(activity)?.disableReaderMode(activity)
  }

  private companion object {
    val OFF = Any()
  }
}

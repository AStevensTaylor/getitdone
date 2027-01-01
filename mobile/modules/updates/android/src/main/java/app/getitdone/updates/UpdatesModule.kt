package app.getitdone.updates

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.pm.PackageInfoCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.MessageDigest

private const val RESULT = "app.getitdone.updates.RESULT"

/** Installs a newer build of this app over itself. Android refuses one that's older or signed with another key. */
class UpdatesModule : Module() {
  @Volatile private var onScreen = false
  private val context get() = requireNotNull(appContext.reactContext)
  private val installed: PackageInfo get() = context.packageManager.getPackageInfo(context.packageName, 0)

  override fun definition() = ModuleDefinition {
    Name("Updates")
    OnActivityEntersForeground { onScreen = true }
    OnActivityEntersBackground { onScreen = false }
    Constant("version") { installed.versionName ?: "" }
    Constant("code") { PackageInfoCompat.getLongVersionCode(installed).toDouble() }
    Constant("canBeQuiet") { Build.VERSION.SDK_INT >= 31 }

    AsyncFunction("inspect") { path: String ->
      val found = context.packageManager.getPackageArchiveInfo(path, PackageManager.GET_SIGNING_CERTIFICATES)?.takeIf { it.packageName == context.packageName && signers(it) == signers(context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)) }
      mapOf("hash" to hash(File(path)), "version" to (found?.versionName ?: ""), "code" to (found?.let { PackageInfoCompat.getLongVersionCode(it).toDouble() } ?: 0.0))
    }
    Function("metered") { context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered }
    Function("allowed") { context.packageManager.canRequestPackageInstalls() }
    Function("askAllowed") {
      context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    AsyncFunction("install") { path: String, quietly: Boolean, promise: Promise -> install(File(path), quietly, promise) }
  }

  private fun signers(of: PackageInfo) = of.signingInfo?.apkContentsSigners?.toSet()

  private fun hash(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val part = ByteArray(1 shl 16)
      while (true) digest.update(part, 0, input.read(part).takeIf { it > 0 } ?: break)
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  private fun install(file: File, quietly: Boolean, promise: Promise) {
    val installer = context.packageManager.packageInstaller
    // What an earlier try left behind
    for (old in installer.mySessions) runCatching { installer.abandonSession(old.sessionId) }
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(context.packageName)
      if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    val id = installer.createSession(params)
    try {
      installer.openSession(id).use { session ->
        session.openWrite("app", 0, file.length()).use { out ->
          file.inputStream().use { it.copyTo(out) }
          session.fsync(out)
        }
        // Copying took a while
        if (quietly && onScreen) {
          session.abandon()
          return promise.resolve("in use")
        }
        // Mutable, as Android fills in the result
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val result = PendingIntent.getBroadcast(context, id, Intent(RESULT).setPackage(context.packageName), PendingIntent.FLAG_UPDATE_CURRENT or mutable)
        ContextCompat.registerReceiver(context, Result(id, quietly, promise), IntentFilter(RESULT), ContextCompat.RECEIVER_NOT_EXPORTED)
        session.commit(result.intentSender)
      }
    } catch (e: Exception) {
      runCatching { installer.abandonSession(id) }
      throw e
    }
  }

  private class Result(private val id: Int, private val quietly: Boolean, private val promise: Promise) : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, id) != id) return
      val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
      if (status == PackageInstaller.STATUS_PENDING_USER_ACTION && !quietly) {
        // Not waiting for the answer: they may leave that window open, and Android says itself if it fails
        IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        context.unregisterReceiver(this)
        return promise.resolve("asked")
      }
      context.unregisterReceiver(this)
      promise.resolve(when (status) {
        PackageInstaller.STATUS_PENDING_USER_ACTION -> "ask".also { runCatching { context.packageManager.packageInstaller.abandonSession(id) } }
        else -> intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "failed"
      })
    }
  }
}

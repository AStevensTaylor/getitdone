package app.getitdone.proofs

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle

/** What Health Connect opens when someone asks why this app wants their data. See plugins/health-connect.js. */
class PrivacyActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    AlertDialog.Builder(this)
      .setTitle("Your health data")
      .setMessage("GetItDone reads your steps, exercise or sleep only when you finish a task with such a goal. It adds them up on this phone and sends your own server just the total. It never changes your health data.")
      .setPositiveButton("OK", null)
      .setOnDismissListener { finish() }
      .show()
  }
}

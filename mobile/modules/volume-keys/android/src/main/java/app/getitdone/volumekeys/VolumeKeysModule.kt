package app.getitdone.volumekeys

import android.content.Context
import android.view.KeyEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class VolumeKeysModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VolumeKeys")
    View(VolumeKeysView::class) { Events("onPress") }
  }
}

/** Draws nothing. As a view, it gets the keys of the window it's in, which for a page is a dialog and not the activity. */
class VolumeKeysView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPress by EventDispatcher<Unit>()

  init {
    addOnUnhandledKeyEventListener { _, event ->
      val ours = event.keyCode == KeyEvent.KEYCODE_VOLUME_UP || event.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN
      if (ours && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) onPress(Unit)
      ours
    }
  }
}

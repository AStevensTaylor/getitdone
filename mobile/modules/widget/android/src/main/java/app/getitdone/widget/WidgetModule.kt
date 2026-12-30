package app.getitdone.widget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Widget")
    Function("show") { snapshot: String ->
      val context = requireNotNull(appContext.reactContext)
      Snapshot.save(context, snapshot)
      TaskWidget.refresh(context)
    }
  }
}

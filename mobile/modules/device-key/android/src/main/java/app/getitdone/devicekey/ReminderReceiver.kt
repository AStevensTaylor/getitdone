package app.getitdone.devicekey

import android.content.Context
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate

private fun taskOf(n: Notification) = n.notificationRequest.identifier.substringBefore('@')

/**
 * Shows the app's notifications, as Expo's own receiver does, but a task's new reminder takes the place of its last
 * one. Expo only replaces those with the same id, and each reminder that's set ahead needs its own.
 */
class ReminderReceiver : NotificationsService() {
  override fun getPresentationDelegate(context: Context) = object : ExpoPresentationDelegate(context) {
    override fun presentNotification(notification: Notification, behavior: NotificationBehaviorRecord?) {
      val id = notification.notificationRequest.identifier
      val older = getAllPresentedNotifications().filter { taskOf(it) == taskOf(notification) }.map { it.notificationRequest.identifier } - id
      if (older.isNotEmpty()) dismissNotifications(older)
      super.presentNotification(notification, behavior)
    }
  }
}

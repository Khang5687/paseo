package sh.paseo.sendkeepalive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import java.util.concurrent.atomic.AtomicInteger

/**
 * A foreground service of type `shortService` that lives while the to-send list needs the process.
 * It does two things:
 *
 * - The notice keeps the process out of Android's freezer and its network up after Home.
 * - It runs the JS task `PaseoSendInBackground` (registered in the app's to-send list) until the
 *   list is empty. React Native stops JS timers when the app leaves the screen unless a headless
 *   task runs, and without timers the connection's ping stops and the host drops the socket.
 *
 * `shortService` needs no extra permission or Play declaration and Android allows about three
 * minutes; on timeout the service stops and an unfinished send resumes when the app is back.
 * Android 12+ shows the notice only when the service runs longer than about ten seconds.
 */
class PaseoSendService : HeadlessJsTaskService() {
  private var taskRunning = false

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE)
    if (title == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    try {
      startInForeground(title, intent.getStringExtra(EXTRA_CHANNEL_NAME) ?: title)
    } catch (error: Exception) {
      Log.w(TAG, "Could not show the sending notice", error)
      stopSelf()
      return START_NOT_STICKY
    } finally {
      // Only now, with the notice there, may a stop end the service from outside.
      startsOnTheirWay.decrementAndGet()
    }
    if (startsOnTheirWay.get() == 0 && stopAsked) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (!taskRunning) {
      taskRunning = true
      startTask(HeadlessJsTaskConfig(TASK_NAME, Arguments.createMap(), 0, true))
    }
    // Never restarted after the process dies: the app resumes its to-send list when it opens.
    return START_NOT_STICKY
  }

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    taskRunning = false
    super.onHeadlessJsTaskFinish(taskId)
  }

  // The shortService time is up: Android 14 calls this one, Android 15+ the one below.
  override fun onTimeout(startId: Int) {
    stopSelf()
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  private fun startInForeground(title: String, channelName: String) {
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL_ID, channelName, NotificationManager.IMPORTANCE_LOW)
    )
    val open =
      packageManager.getLaunchIntentForPackage(packageName)?.let {
        PendingIntent.getActivity(
          this,
          0,
          it,
          PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
      }
    val notification =
      Notification.Builder(this, CHANNEL_ID)
        .setSmallIcon(smallIcon())
        .setContentTitle(title)
        .setProgress(0, 0, true)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(open)
        .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  // expo-notifications writes the app's monochrome notification icon as `notification_icon`.
  private fun smallIcon(): Int {
    val icon = resources.getIdentifier("notification_icon", "drawable", packageName)
    return if (icon != 0) icon else applicationInfo.icon
  }

  companion object {
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_CHANNEL_NAME = "channelName"
    private const val TASK_NAME = "PaseoSendInBackground"
    private const val CHANNEL_ID = "paseo-sending"
    private const val NOTIFICATION_ID = 7341
    private const val TAG = "PaseoSendService"

    private val startsOnTheirWay = AtomicInteger()
    @Volatile private var stopAsked = false

    fun start(context: Context, title: String, channelName: String) {
      val intent =
        Intent(context, PaseoSendService::class.java)
          .putExtra(EXTRA_TITLE, title)
          .putExtra(EXTRA_CHANNEL_NAME, channelName)
      stopAsked = false
      startsOnTheirWay.incrementAndGet()
      try {
        context.startForegroundService(intent)
      } catch (error: Exception) {
        startsOnTheirWay.decrementAndGet()
        throw error
      }
    }

    /**
     * Android ends the app when a service stops before it showed its notice, and a message can
     * arrive that fast. A start on its way then stops itself.
     */
    fun stop(context: Context) {
      stopAsked = true
      if (startsOnTheirWay.get() == 0) {
        context.stopService(Intent(context, PaseoSendService::class.java))
      }
    }
  }
}

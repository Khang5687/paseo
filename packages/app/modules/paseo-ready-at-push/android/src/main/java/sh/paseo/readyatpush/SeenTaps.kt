package sh.paseo.readyatpush

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * The taps on notifications that Android brought already. An activity that Android makes again gets
 * the intent it was first made with, days later too. Expo would send an old tap in it to JavaScript
 * once more, and then drop the tap that really opened the app. See docs/notifications.md.
 */
internal object SeenTaps {
  private const val KEY = "seenTaps"
  private const val MOST = 20
  private const val MESSAGE_ID = "google.message_id"

  fun isTap(intent: Intent?) = intent?.hasExtra(MESSAGE_ID) == true

  /** Call before Expo reads the intent of a new activity. */
  fun takeOldTapOut(activity: Activity) = safely {
    val intent = activity.intent
    if (isTap(intent) && !isNew(activity, intent)) intent.removeExtra(MESSAGE_ID)
  }

  fun add(context: Context, intent: Intent) = safely {
    if (isTap(intent)) isNew(context, intent)
  }

  private fun isNew(context: Context, intent: Intent): Boolean {
    val id = intent.getStringExtra(MESSAGE_ID) ?: return true
    val preferences = ReadyAtPush.preferences(context)
    val seen = preferences.getString(KEY, null).orEmpty().lines().filter { it.isNotEmpty() }
    if (id in seen) return false
    preferences.edit().putString(KEY, (seen + id).takeLast(MOST).joinToString("\n")).apply()
    return true
  }

  /** The window must open in any case. */
  private fun safely(run: () -> Unit) {
    try {
      run()
    } catch (error: Exception) {
      Log.w(ReadyAtPush.TAG, "Could not read the tap", error)
    }
  }
}

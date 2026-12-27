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
  /** The tap that made the activity. It can come back after any number of later taps, so it has its own place. */
  private const val MADE_BY = "madeBy"
  private const val MOST = 20
  private const val MESSAGE_ID = "google.message_id"

  fun isTap(intent: Intent?) = intent?.hasExtra(MESSAGE_ID) == true

  /** Call before Expo reads the intent of a new activity. */
  fun takeOldTapOut(activity: Activity) = safely {
    val intent = activity.intent
    val id = intent?.getStringExtra(MESSAGE_ID) ?: return@safely
    val preferences = ReadyAtPush.preferences(activity)
    val isNew = remember(activity, id)
    if (!isNew || id == preferences.getString(MADE_BY, null)) intent.removeExtra(MESSAGE_ID)
    preferences.edit().putString(MADE_BY, id).apply()
  }

  fun add(context: Context, intent: Intent) = safely {
    intent.getStringExtra(MESSAGE_ID)?.let { remember(context, it) }
  }

  /** False: it was here before. */
  private fun remember(context: Context, id: String): Boolean {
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

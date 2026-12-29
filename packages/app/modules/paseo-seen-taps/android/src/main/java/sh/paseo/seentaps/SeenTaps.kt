package sh.paseo.seentaps

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * The taps on notifications that Android brought already. A window that Android makes again gets the
 * intent it was first made with, days later too. Expo would send an old tap in it to JavaScript once
 * more, and then drop the tap that really opened the app. See docs/notifications.md.
 */
internal object SeenTaps {
  private const val TAG = "SeenTaps"
  private const val PREFERENCES = "paseo-seen-taps"
  private const val LAST = "last"
  private const val MADE_WINDOW = "madeWindow"
  private const val MESSAGE_ID = "google.message_id"

  /** Call before Expo reads the intent of a new window. */
  fun takeOldTapOut(activity: Activity) = safely {
    val intent = activity.intent
    val id = intent?.getStringExtra(MESSAGE_ID) ?: return@safely
    val memory = read(activity)
    if (memory.isOld(id)) intent.removeExtra(MESSAGE_ID)
    write(activity, memory.plus(id).copy(madeWindow = id))
  }

  fun add(context: Context, intent: Intent) = safely {
    val id = intent.getStringExtra(MESSAGE_ID) ?: return@safely
    write(context, read(context).plus(id))
  }

  private fun preferences(context: Context) = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  private fun read(context: Context): TapMemory {
    val saved = preferences(context)
    val last = saved.getString(LAST, null).orEmpty().lines().filter { it.isNotEmpty() }
    return TapMemory(last, saved.getString(MADE_WINDOW, null))
  }

  private fun write(context: Context, memory: TapMemory) {
    preferences(context).edit()
      .putString(LAST, memory.last.joinToString("\n"))
      .putString(MADE_WINDOW, memory.madeWindow)
      .apply()
  }

  /** The window must open in any case. */
  private fun safely(run: () -> Unit) {
    try {
      run()
    } catch (error: Exception) {
      Log.w(TAG, "Could not read the tap", error)
    }
  }
}

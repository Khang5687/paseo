package sh.paseo.readyatpush

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import com.facebook.react.ReactApplication
import org.json.JSONObject

/** What a push says: its chat, and whether that needs him. */
internal data class Push(val chat: Chat, val needsHim: Boolean)

/** The chat a push names. */
internal data class Chat(val serverId: String, val agentId: String) {
  companion object {
    /** `body` is where Expo puts the data of a push, in the broadcast and in the intent of a tap. */
    fun of(body: String?): Push? {
      val data = body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
      val chat = Chat(data.optString("serverId"), data.optString("agentId"))
      if (chat.serverId.isEmpty() || chat.agentId.isEmpty()) return null
      return Push(chat, ReadyRules.needsHim(data.optString("reason"), data.optBoolean("question")))
    }
  }
}

/**
 * Builds the screen of a chat when a push says that it needs him, while the app is closed. See
 * docs/ready-at-push.md.
 */
internal object ReadyAtPush {
  const val TAG = "PaseoReadyAtPush"
  private const val PREFERENCES = "paseo-ready-at-push"
  private const val ENABLED = "enabled"
  private const val LAST_AT = "lastAt"
  private const val LAST_TAP = "lastTap"
  private const val EXTRA_MESSAGE_ID = "google.message_id"
  private const val JOB_BUILD = 73421
  const val JOB_LET_GO = 73422

  /** The chat the next job builds. */
  var asked: Chat? = null
    private set

  /** When the push for it came. */
  var heardAt = 0L
    private set

  /** What opened the window: a tap for the built chat ("same"), a tap for something else ("other") or no tap ("icon"). */
  @Volatile
  var opening: String? = null
    private set

  fun preferences(context: Context) =
    context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  fun setEnabled(context: Context, enabled: Boolean) =
    preferences(context).edit().putBoolean(ENABLED, enabled).apply()

  fun hostOf(context: Context) =
    (context.applicationContext as? ReactApplication)?.reactHost as? ReadyReactHost

  fun heard(context: Context, body: String?) {
    val push = Chat.of(body)?.takeIf { it.needsHim } ?: return
    val preferences = preferences(context)
    if (!preferences.getBoolean(ENABLED, true)) return
    val now = System.currentTimeMillis()
    if (!ReadyRules.isPauseOver(preferences.getLong(LAST_AT, 0), now)) return
    if (hasNoNetworkInBackground(context)) return
    val host = hostOf(context) ?: return
    // Nothing built: something else runs in here without a window, such as photos being sent.
    if (host.hadWindow || (host.currentReactContext != null && host.builtChat == null)) return
    preferences.edit().putLong(LAST_AT, now).apply()
    asked = push.chat
    heardAt = now
    context.getSystemService(JobScheduler::class.java).cancel(JOB_LET_GO)
    schedule(context, JOB_BUILD) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setExpedited(true) else setOverrideDeadline(0)
    }
  }

  /** The battery saver and the data saver take it from an app without a window. */
  private fun hasNoNetworkInBackground(context: Context): Boolean {
    if (context.getSystemService(PowerManager::class.java).isPowerSaveMode) return true
    val network = context.getSystemService(ConnectivityManager::class.java)
    val saver = network.restrictBackgroundStatus
    return saver == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED && network.isActiveNetworkMetered
  }

  /** It has no deadline, so Android does not wake the phone for it. */
  fun letGoLater(context: Context) =
    schedule(context, JOB_LET_GO) { setMinimumLatency(ReadyRules.PAUSE_MS) }

  private fun schedule(context: Context, id: Int, how: JobInfo.Builder.() -> Unit) {
    val job = JobInfo.Builder(id, ComponentName(context, ReadyJob::class.java)).apply(how).build()
    context.getSystemService(JobScheduler::class.java).schedule(job)
  }

  /** Never in the way of the window. */
  fun opened(context: Context, intent: Intent?, built: Chat?) {
    try {
      noteOpening(context, intent, built)
    } catch (error: Exception) {
      Log.w(TAG, "Could not note how the app was opened", error)
    }
  }

  private fun noteOpening(context: Context, intent: Intent?, built: Chat?) {
    val tap = intent?.getStringExtra(EXTRA_MESSAGE_ID)?.takeIf { isNewTap(context, it) }
    val tapped = tap?.let { Chat.of(intent.getStringExtra("body"))?.chat }
    val how = { asked: Chat? ->
      if (tap == null) "icon" else if (tapped != null && tapped == asked) "same" else "other"
    }
    opening = how(built)
    ReadyLog.opened(context, built != null, how)
  }

  /** Android gives an activity it makes again its first intent once more, also when that was a tap. */
  private fun isNewTap(context: Context, id: String): Boolean {
    val preferences = preferences(context)
    if (preferences.getString(LAST_TAP, null) == id) return false
    preferences.edit().putString(LAST_TAP, id).apply()
    return true
  }
}

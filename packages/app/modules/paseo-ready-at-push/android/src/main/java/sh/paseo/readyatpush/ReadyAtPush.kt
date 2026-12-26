package sh.paseo.readyatpush

import android.app.Activity
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import com.facebook.react.ReactApplication
import org.json.JSONObject

/** The chat a push names. */
internal data class Chat(val serverId: String, val agentId: String) {
  companion object {
    /** `body` is where Expo puts the data of a push, in the broadcast and in the intent of a tap. */
    fun of(body: String?): Pair<Chat, String?>? {
      val data = body?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
      val chat = Chat(data.optString("serverId"), data.optString("agentId"))
      if (chat.serverId.isEmpty() || chat.agentId.isEmpty()) return null
      return chat to data.optString("reason")
    }
  }
}

/**
 * Builds the screen of a chat when a push says that it needs him, while the app is closed. See
 * docs/ready-at-push.md.
 */
internal object ReadyAtPush {
  private const val PREFERENCES = "paseo-ready-at-push"
  private const val ENABLED = "enabled"
  private const val LAST_AT = "lastAt"
  private const val EXTRA_MESSAGE_ID = "google.message_id"
  private const val JOB_BUILD = 73421
  const val JOB_LET_GO = 73422

  /** The chat that is built or being built, until a window opens. */
  @Volatile
  var chat: Chat? = null
    private set

  /** When the push for [chat] came. */
  @Volatile
  var heardAt = 0L
    private set

  /** What opened the window: a tap for [chat] ("same"), a tap for something else ("other") or no tap ("icon"). */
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
    val (chat, reason) = Chat.of(body) ?: return
    if (!ReadyRules.needsHim(reason)) return
    val preferences = preferences(context)
    if (!preferences.getBoolean(ENABLED, true)) return
    val now = System.currentTimeMillis()
    if (!ReadyRules.isPauseOver(preferences.getLong(LAST_AT, 0), now)) return
    // The battery saver takes the network from an app without a window.
    if (context.getSystemService(PowerManager::class.java).isPowerSaveMode) return
    val host = hostOf(context) ?: return
    // Without a chat, something else runs in here without a window, such as photos being sent.
    if (host.hadWindow || (host.currentReactContext != null && this.chat == null)) return
    preferences.edit().putLong(LAST_AT, now).apply()
    this.chat = chat
    heardAt = now
    context.getSystemService(JobScheduler::class.java).cancel(JOB_LET_GO)
    schedule(context, JOB_BUILD) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setExpedited(true) else setOverrideDeadline(0)
    }
  }

  /** It has no deadline, so Android does not wake the phone for it. */
  fun letGoLater(context: Context) =
    schedule(context, JOB_LET_GO) { setMinimumLatency(ReadyRules.PAUSE_MS) }

  private fun schedule(context: Context, id: Int, how: JobInfo.Builder.() -> Unit) {
    val job = JobInfo.Builder(id, ComponentName(context, ReadyJob::class.java)).apply(how).build()
    context.getSystemService(JobScheduler::class.java).schedule(job)
  }

  fun letGo(context: Context) {
    hostOf(context)?.letGo()
    chat = null
  }

  fun windowOpens(context: Context, isBuilt: Boolean) {
    val intent = (context as? Activity)?.intent
    val isAgain = ((intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    val isTap = !isAgain && intent?.hasExtra(EXTRA_MESSAGE_ID) == true
    val tapped = if (isTap) Chat.of(intent?.getStringExtra("body"))?.first else null
    val how = { asked: Chat? ->
      if (!isTap) "icon" else if (tapped != null && tapped == asked) "same" else "other"
    }
    ReadyLog.opened(context, isBuilt, how)
    opening = how(chat)
    ReadyJob.windowOpened()
  }
}

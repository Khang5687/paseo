package sh.paseo.readyatpush

import android.app.NotificationManager
import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * The work itself. Android keeps the phone awake for a job, so it ends as soon as the chat is ready,
 * and after [MOST_MS] in any case. An app that was closed is a closed app in memory again then: its
 * engine stands still until he opens it, and ten minutes later the screen is let go. While he uses
 * the phone it waits another ten minutes: the end of an engine and a tap at the same moment are best
 * kept apart.
 */
class ReadyJob : JobService() {
  private val main = Handler(Looper.getMainLooper())
  private var params: JobParameters? = null
  private var work: Work? = null
  private var entry: ReadyLog.Entry? = null
  private val tooLong = Runnable { end("too long") }

  override fun onStartJob(params: JobParameters): Boolean {
    if (params.jobId == ReadyAtPush.JOB_LET_GO) {
      val host = ReadyAtPush.hostOf(this)
      if (host?.builtChat == null) return false
      if (getSystemService(PowerManager::class.java).isInteractive) ReadyAtPush.letGoLater(this)
      else host.letGo()
      return false
    }
    val host = ReadyAtPush.hostOf(this)
    val (work, chat) = ReadyAtPush.asked ?: return false
    // He may have opened or left the app since the push.
    if (host == null || host.workNow() != work) return false
    this.params = params
    this.work = work
    running = this
    main.postDelayed(tooLong, MOST_MS)
    startOnceShown(host, chat, LOOKS)
    return true
  }

  /**
   * Firebase shows the notification on a thread of its own, a moment after our receiver ran. The
   * work waits for it, so that it cannot be what makes it late. Without a notification there is
   * nothing to tap: he turned them off, or took this one away.
   */
  private fun startOnceShown(host: ReadyReactHost, chat: Chat, looks: Int) {
    if (running !== this) return
    val shown = getSystemService(NotificationManager::class.java).activeNotifications
    val isShown = shown.any { it.postTime >= ReadyAtPush.heardAt - ALREADY_MS }
    if (isShown) startSafely(host, chat)
    else if (looks > 0) main.postDelayed({ startOnceShown(host, chat, looks - 1) }, LOOK_AGAIN_MS)
    else end("no notification")
  }

  private fun startSafely(host: ReadyReactHost, chat: Chat) {
    try {
      entry = ReadyLog.Entry(applicationContext, requireNotNull(work), chat)
      if (work == Work.LOAD) startTask(requireNotNull(host.currentReactContext), chat)
      else build(host, chat)
    } catch (error: Exception) {
      failed(error)
    }
  }

  private fun failed(error: Exception) {
    Log.w(ReadyAtPush.TAG, "Could not get the chat ready", error)
    if (running === this) end("failed")
  }

  private fun build(host: ReadyReactHost, chat: Chat) {
    host.addReactInstanceEventListener(
      object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
          host.removeReactInstanceEventListener(this)
          main.post { startTask(context, null) }
        }
      }
    )
    host.build(applicationContext, chat, ::failed)
  }

  /**
   * React Native stops JavaScript's timers without a window, except while a task runs. An app that
   * was open gets `chat` from it, a closed one asks for its chat at its start.
   */
  private fun startTask(context: ReactContext, chat: Chat?) {
    if (running !== this) return
    val data = Arguments.createMap()
    if (chat != null) {
      val named = Arguments.createMap()
      named.putString("serverId", chat.serverId)
      named.putString("agentId", chat.agentId)
      data.putMap("chat", named)
    }
    HeadlessJsTaskContext.getInstance(context)
      .startTask(HeadlessJsTaskConfig(TASK, data, MOST_MS, true))
  }

  override fun onStopJob(params: JobParameters): Boolean {
    end("stopped by Android")
    return false
  }

  private fun end(outcome: String) {
    val params = params ?: return
    this.params = null
    if (running === this) running = null
    main.removeCallbacks(tooLong)
    entry?.ends(outcome)
    if (outcome != OPENED && work == Work.BUILD) ReadyAtPush.letGoLater(this)
    jobFinished(params, false)
  }

  companion object {
    private const val TASK = "PaseoReadyAtPush"
    private const val OPENED = "opened"

    /** Only a host that does not answer makes the work this long. */
    private const val MOST_MS = 20_000L
    private const val LOOK_AGAIN_MS = 50L
    private const val LOOKS = 60

    /** Firebase can be faster than our receiver. */
    private const val ALREADY_MS = 1_000L
    private var running: ReadyJob? = null

    fun workEnded(outcome: String) {
      Handler(Looper.getMainLooper()).post { running?.end(outcome) }
    }

    fun windowOpened() {
      running?.end(OPENED)
    }
  }
}

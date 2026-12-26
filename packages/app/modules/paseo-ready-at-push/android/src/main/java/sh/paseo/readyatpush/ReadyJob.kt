package sh.paseo.readyatpush

import android.app.NotificationManager
import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * The work itself. Android keeps the phone awake for a job, so it ends as soon as the chat is built,
 * and after [MOST_MS] in any case. Then the app is a closed app in memory again: its engine stands
 * still until he opens it, and ten minutes later the screen is let go.
 */
class ReadyJob : JobService() {
  private val main = Handler(Looper.getMainLooper())
  private var params: JobParameters? = null
  private var work: ReadyLog.Work? = null
  private val tooLong = Runnable { end("too long") }

  override fun onStartJob(params: JobParameters): Boolean {
    if (params.jobId == ReadyAtPush.JOB_LET_GO) {
      ReadyAtPush.letGo(this)
      return false
    }
    val host = ReadyAtPush.hostOf(this)
    val chat = ReadyAtPush.chat
    if (host == null || chat == null || host.hadWindow) return false
    this.params = params
    running = this
    main.postDelayed(tooLong, MOST_MS)
    buildOnceShown(host, chat, LOOKS)
    return true
  }

  /**
   * Firebase shows the notification on a thread of its own, a moment after our receiver ran. The
   * work waits for it, so that it cannot be what makes it late. Without a notification there is
   * nothing to tap: he turned them off, or took this one away.
   */
  private fun buildOnceShown(host: ReadyReactHost, chat: Chat, looks: Int) {
    if (running !== this) return
    val shown = getSystemService(NotificationManager::class.java).activeNotifications
    val isShown = shown.any { it.postTime >= ReadyAtPush.heardAt - ALREADY_MS }
    if (isShown) build(host, chat)
    else if (looks > 0) main.postDelayed({ buildOnceShown(host, chat, looks - 1) }, LOOK_AGAIN_MS)
    else end("no notification")
  }

  private fun build(host: ReadyReactHost, chat: Chat) {
    work = ReadyLog.Work(applicationContext, chat)
    host.addReactInstanceEventListener(
      object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
          host.removeReactInstanceEventListener(this)
          main.post { keepTimersOn(context) }
        }
      }
    )
    host.build(applicationContext)
  }

  /** React Native stops JavaScript's timers without a window, except while a task runs. */
  private fun keepTimersOn(context: ReactContext) {
    if (running !== this) return
    HeadlessJsTaskContext.getInstance(context)
      .startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), MOST_MS, true))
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
    work?.ends(outcome)
    if (work == null) ReadyAtPush.letGo(this)
    else if (outcome != OPENED) ReadyAtPush.letGoLater(this)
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

    fun chatIsReady() = Handler(Looper.getMainLooper()).post { running?.end("ready") }

    fun windowOpened() = running?.end(OPENED)
  }
}

package sh.paseo.readyatpush

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactActivity
import com.facebook.react.ReactHost
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import com.facebook.react.runtime.ReactSurfaceImpl
import com.facebook.react.runtime.ReactSurfaceView

/**
 * React Native's host, which can build the app's screen without a window and hands it to the window
 * that opens later. Used on the main thread only, but for [builtChat].
 */
@OptIn(UnstableReactNativeAPI::class)
class ReadyReactHost(private val host: ReactHost) : ReactHost by host {
  private class Built(val chat: Chat, val surface: ReactSurfaceImpl)

  private val main = Handler(Looper.getMainLooper())

  @Volatile
  private var built: Built? = null

  /** Notes how he opened the app, until that is known. */
  private var noteOpening: ((Intent?) -> Unit)? = null

  /** The intent the activity got since it was last in front. */
  private var newIntent: Intent? = null

  /** Android made a new activity, so its first intent is what brought him. */
  private var isNewActivity = false

  /** Tells the host again that the activity on the screen is there. */
  private var resumeAgain: (() -> Unit)? = null

  private var isLettingGo = false

  /** The activity that was made while the old engine ended. */
  private var newActivity: ReactActivity? = null

  /** A tap that came while the old engine ended. Expo gave it to the JavaScript that was ending. */
  private var lostTap: Intent? = null

  /** The chat whose screen waits for a window. */
  internal val builtChat: Chat?
    get() = built?.chat

  /** Since the process started. From then on the app itself is there, and nothing is built ahead. */
  internal var hadWindow = false
    private set

  private var isInFront = false

  /** What a push may do now. */
  internal fun workNow() =
    ReadyRules.work(
      hadWindow = hadWindow,
      isInFront = isInFront,
      hasEngine = currentReactContext != null,
      hasBuilt = built != null,
    )

  /** An older screen goes first, so this can end later than the call. */
  internal fun build(context: Context, chat: Chat, onError: (Exception) -> Unit) = letGo {
    if (!hadWindow) {
      try {
        val surface = ReactSurfaceImpl(context, MAIN, null)
        surface.attach(host)
        built = Built(chat, surface)
        surface.prerender()
      } catch (error: Exception) {
        built = null
        onError(error)
      }
    }
  }

  /** Ends the JavaScript engine with the screen that was built. */
  internal fun letGo(then: () -> Unit = {}) {
    if (built == null || hadWindow) return then()
    built = null
    isLettingGo = true
    host.destroy("The screen built at a push was not opened", null) {
      main.post {
        isLettingGo = false
        // A window that opened meanwhile was forgotten in one of the steps of the end.
        resumeAgain?.let {
          host.onHostPause()
          it()
        }
        bringLostTap()
        then()
      }
    }
  }

  private fun bringLostTap() {
    val activity = newActivity
    val tap = lostTap
    newActivity = null
    lostTap = null
    if (tap != null) activity?.onNewIntent(tap)
  }

  override fun createSurface(context: Context, moduleName: String, initialProps: Bundle?): ReactSurface {
    if (isLettingGo && context is ReactActivity) {
      newActivity = context
      lostTap = context.intent?.takeIf(ReadyAtPush::isTap)
    }
    isNewActivity = true
    val given = built
    val isFirst = !hadWindow
    built = null
    hadWindow = true
    if (isFirst) {
      ReadyJob.windowOpened()
      noteOpening = { ReadyAtPush.opened(context, it, given?.chat) }
    }
    if (given == null || moduleName != MAIN) return host.createSurface(context, moduleName, initialProps)
    given.surface.attachView(ReactSurfaceView(context, given.surface))
    return given.surface
  }

  override fun onNewIntent(intent: Intent) {
    newIntent = intent
    if (isLettingGo && ReadyAtPush.isTap(intent)) lostTap = intent
    host.onNewIntent(intent)
  }

  /**
   * An app that Android ended keeps its place in the list of apps. A tap then makes the activity again
   * with the intent it had, often that of the icon, and brings its own as a new one before the resume.
   */
  private fun windowIsThere(activity: Activity?) {
    isInFront = true
    val note = noteOpening
    noteOpening = null
    val intent = newIntent ?: activity?.intent?.takeIf { isNewActivity }
    isNewActivity = false
    if (note != null) note(intent)
    else if (activity != null) ReadyAtPush.cameBack(activity, intent)
  }

  private fun windowIsAway() {
    isInFront = false
    newIntent = null
    resumeAgain = null
  }

  override fun onHostResume(activity: Activity?, defaultBackButtonImpl: DefaultHardwareBackBtnHandler?) {
    windowIsThere(activity)
    resumeAgain = { host.onHostResume(activity, defaultBackButtonImpl) }
    host.onHostResume(activity, defaultBackButtonImpl)
  }

  override fun onHostResume(activity: Activity?) {
    windowIsThere(activity)
    resumeAgain = { host.onHostResume(activity) }
    host.onHostResume(activity)
  }

  override fun onHostPause(activity: Activity?) {
    windowIsAway()
    host.onHostPause(activity)
  }

  override fun onHostPause() {
    windowIsAway()
    host.onHostPause()
  }

  private companion object {
    const val MAIN = "main"
  }
}

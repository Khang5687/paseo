

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import android.view.FrameMetrics
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.ReactPackage
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.runtime.ReactSurfaceImpl
import com.facebook.react.runtime.ReactSurfaceView
import java.io.File

/** Lab trial: React Native's host, which hands the window a screen that was built before there was a window. */
@OptIn(UnstableReactNativeAPI::class)
class LabHost(val real: ReactHost) : ReactHost by real {
  private var built: ReactSurfaceImpl? = null

  fun build(context: Context) {
    val surface = ReactSurfaceImpl(context, "main", null)
    surface.attach(real)
    built = surface
    surface.prerender()
  }

  override fun createSurface(context: Context, moduleName: String, initialProps: Bundle?): ReactSurface {
    val surface = built ?: return real.createSurface(context, moduleName, initialProps)
    built = null
    surface.attachView(ReactSurfaceView(context, surface))
    Log.i("SPEEDMARK", "built-before")
    return surface
  }

  companion object {
    /** The lab turns the engine's "no garbage collection until the screen is up" on with a file. */
    @JvmStatic var oldGen = false

    fun make(context: Context, packageList: List<ReactPackage>): ReactHost {
      oldGen = File(context.filesDir, "oldgen").exists()
      if (oldGen) Log.i("SPEEDMARK", "oldgen")
      return LabHost(LabReactHostFactory.getDefaultReactHost(context, packageList))
    }
  }
}

/** Stands for a push: Android makes the process, and this decides how much of the app starts in it. */
class LabWake : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val mode = intent.getStringExtra("mode")
    val app = context.applicationContext
    val host = (app as ReactApplication).reactHost as LabHost
    Log.i("SPEEDWAKE", "mode $mode")
    // Timers stand still without a window, except while a task runs. A push that has work to do starts one too.
    host.addReactInstanceEventListener(object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        Handler(Looper.getMainLooper()).post {
          HeadlessJsTaskContext.getInstance(context)
            .startTask(HeadlessJsTaskConfig("LabWake", Arguments.createMap(), 60_000, true))
        }
      }
    })
    if (mode == "load") host.start()
    if (mode == "build") host.build(app)
    val pending = goAsync()
    Handler(Looper.getMainLooper()).postDelayed({ pending.finish() }, 9000)
  }
}

object LabFrames {
  /** One line per drawn picture: when it was due, and ms for waiting, input + animation (views are made here), layout, draw, sync, commands, swap, all. */
  fun watch(activity: Activity) {
    val thread = HandlerThread("lab-frames")
    thread.start()
    val parts = intArrayOf(
      FrameMetrics.UNKNOWN_DELAY_DURATION,
      FrameMetrics.ANIMATION_DURATION,
      FrameMetrics.LAYOUT_MEASURE_DURATION,
      FrameMetrics.DRAW_DURATION,
      FrameMetrics.SYNC_DURATION,
      FrameMetrics.COMMAND_ISSUE_DURATION,
      FrameMetrics.SWAP_BUFFERS_DURATION,
      FrameMetrics.TOTAL_DURATION,
    )
    val epoch = System.currentTimeMillis() - System.nanoTime() / 1_000_000
    activity.window.addOnFrameMetricsAvailableListener(
      { _, metrics, _ ->
        val due = epoch + metrics.getMetric(FrameMetrics.INTENDED_VSYNC_TIMESTAMP) / 1_000_000
        Log.i("SPEEDFRAME", "$due " + parts.joinToString(" ") { (metrics.getMetric(it) / 1_000_000).toString() })
      },
      Handler(thread.looper),
    )
    val decor = activity.window.decorView
    val listener = object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        if (hasMessage(decor)) {
          decor.viewTreeObserver.registerFrameCommitCallback { Log.i("SPEEDMARK", "chat-frame") }
          decor.post { decor.viewTreeObserver.removeOnPreDrawListener(this) }
        }
        return true
      }
    }
    decor.viewTreeObserver.addOnPreDrawListener(listener)
  }

  private fun hasMessage(view: View): Boolean {
    if (view.visibility != View.VISIBLE) return false
    if (view.getTag(com.facebook.react.R.id.react_test_id) == "assistant-message") return view.height > 0
    if (view !is ViewGroup) return false
    for (index in view.childCount - 1 downTo 0) if (hasMessage(view.getChildAt(index))) return true
    return false
  }
}

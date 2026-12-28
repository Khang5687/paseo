
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Choreographer
import com.facebook.react.ReactApplication
import com.facebook.react.modules.core.ReactChoreographer
import java.util.ArrayDeque

/**
 * Lab only. Every idle frame loop of the app posts through ReactChoreographer, so its queues hold them all.
 * `idle.loops --es keep all|none|<n>` leaves only those in the queues; `all` puts back what was taken out.
 * With a loop taken out the app stops updating: this measures, it does not fix.
 */
object IdleLoops {
  private class Loop(val type: ReactChoreographer.CallbackType, val callback: Choreographer.FrameCallback)

  private val loops = mutableListOf<Loop>()
  private val taken = mutableListOf<Loop>()

  fun start(context: Context) {
    val receiver =
        object : BroadcastReceiver() {
          override fun onReceive(context: Context, intent: Intent) {
            val keep = intent.getStringExtra("keep") ?: "all"
            Handler(Looper.getMainLooper()).post { apply(keep) }
          }
        }
    context.registerReceiver(receiver, IntentFilter("idle.loops"), Context.RECEIVER_EXPORTED)
    val holder =
        object : BroadcastReceiver() {
          override fun onReceive(context: Context, intent: Intent) =
              hold(context, intent.getIntExtra("times", 1), intent.getIntExtra("ms", 250).toLong())
        }
    context.registerReceiver(holder, IntentFilter("frame.hold"), Context.RECEIVER_EXPORTED)
  }

  /** A frame that takes `ms`, as a slow draw does, with the rest of React Native's frame after it. JavaScript hears when it begins. */
  private fun hold(context: Context, times: Int, ms: Long) {
    if (times == 0) return
    ReactChoreographer.getInstance().postFrameCallback(ReactChoreographer.CallbackType.PERF_MARKERS) {
      (context.applicationContext as ReactApplication).reactHost?.currentReactContext?.emitDeviceEvent("labHold", null)
      Log.i("IdleLoops", "hold $times")
      Thread.sleep(ms)
      Handler(Looper.getMainLooper()).postDelayed({ hold(context, times - 1, ms) }, 1500)
    }
  }

  @Suppress("UNCHECKED_CAST")
  private fun queues(): Array<ArrayDeque<Choreographer.FrameCallback>> {
    val choreographer = ReactChoreographer.getInstance()
    val field =
        choreographer.javaClass.declaredFields.first {
          it.type.isArray && it.type.componentType == ArrayDeque::class.java
        }
    field.isAccessible = true
    return field.get(choreographer) as Array<ArrayDeque<Choreographer.FrameCallback>>
  }

  private fun apply(keep: String) {
    val queues = queues()
    synchronized(queues) {
      for (loop in taken) ReactChoreographer.getInstance().postFrameCallback(loop.type, loop.callback)
      taken.clear()
      if (loops.isEmpty() || keep == "all") {
        loops.clear()
        ReactChoreographer.CallbackType.entries.forEachIndexed { index, type ->
          for (callback in queues[index]) loops.add(Loop(type, callback))
        }
      }
      loops.forEachIndexed { index, loop ->
        if (keep == "all" || keep == index.toString()) return@forEachIndexed
        for (queue in queues) if (queue.remove(loop.callback)) taken.add(loop)
      }
      val names = loops.mapIndexed { index, loop -> "$index:${loop.type.ordinal}:${loop.callback.javaClass.name}" }
      Log.i("IdleLoops", "keep=$keep taken=${taken.size} left=${queues.sumOf { it.size }} loops=${names.joinToString(" ")}")
    }
  }
}

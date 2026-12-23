
import android.content.Context
import com.facebook.hermes.instrumentation.HermesSamplingProfiler
import java.io.File

/** Lab only. `files/profile-on` starts sampling the JS thread; `files/profile-dump` stops it and writes `files/profile.json`. */
object SpeedProfile {
  fun start(context: Context) {
    val on = File(context.filesDir, "profile-on")
    val dump = File(context.filesDir, "profile-dump")
    var sampling = false
    fun look() {
      if (!sampling && on.exists()) {
        sampling = true
        HermesSamplingProfiler.enable()
      }
      if (sampling && dump.exists()) {
        sampling = false
        HermesSamplingProfiler.disable()
        HermesSamplingProfiler.dumpSampledTraceToFile(File(context.filesDir, "profile.json").path)
        on.delete()
        dump.delete()
      }
    }
    look()
    Thread {
      while (true) {
        Thread.sleep(100)
        look()
      }
    }.start()
  }
}

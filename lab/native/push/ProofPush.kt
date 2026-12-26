

import android.app.ActivityManager
import android.app.NotificationManager
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

private fun shown(context: Context) =
  context.getSystemService(NotificationManager::class.java).activeNotifications.size

private fun importance(): Int {
  val state = ActivityManager.RunningAppProcessInfo()
  ActivityManager.getMyMemoryState(state)
  return state.importance
}

/** Lab proof: hears the same broadcast as Firebase's own receiver, after it. */
class ProofReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val body = intent.extras?.getString("body")
    Log.i(
      "PROOF",
      "received ordered=$isOrderedBroadcast shown=${shown(context)} importance=${importance()} " +
        "keys=${intent.extras?.keySet()?.sorted()} body=$body",
    )
    val job = JobInfo.Builder(6900, ComponentName(context, ProofJob::class.java)).setExpedited(true).build()
    val said = context.getSystemService(JobScheduler::class.java).schedule(job)
    Log.i("PROOF", "scheduled $said")
  }
}

class ProofJob : JobService() {
  private val main = Handler(Looper.getMainLooper())

  override fun onStartJob(params: JobParameters): Boolean {
    Log.i("PROOF", "job shown=${shown(this)} expedited=${params.isExpeditedJob} importance=${importance()}")
    val host = (application as ReactApplication).reactHost as LabHost
    host.addReactInstanceEventListener(object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        Log.i("PROOF", "engine")
        main.post {
          HeadlessJsTaskContext.getInstance(context)
            .startTask(HeadlessJsTaskConfig("LabWake", Arguments.createMap(), 60_000, true))
        }
      }
    })
    host.build(application)
    for (second in 1..60) main.postDelayed({ Log.i("PROOF", "alive $second importance=${importance()}") }, second * 1000L)
    main.postDelayed({
      Log.i("PROOF", "job ends")
      jobFinished(params, false)
    }, 15_000)
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    Log.i("PROOF", "job stopped by Android ${params.stopReason}")
    return false
  }
}

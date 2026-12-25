

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.FutureTask

/** Lab trial: the last screen of the app, saved when he leaves it, stands there until the chat itself is ready. */
object LastPicture {
  private var loaded: FutureTask<Bitmap?>? = null

  /** What the picture depends on besides the chat: another value, and it is not shown. */
  private fun look(context: Context): String {
    val now = context.resources.configuration
    return "${now.screenWidthDp} ${now.screenHeightDp} ${now.densityDpi} ${now.fontScale} ${now.uiMode} ${now.locales}"
  }

  /** Reads the picture on its own thread while the rest of the app loads. */
  fun load(context: Context) {
    val filesDir = context.filesDir
    loaded = FutureTask(Callable {
      val saved = File(filesDir, "last.look")
      if (!saved.exists() || saved.readText() != look(context)) null
      else BitmapFactory.decodeFile(File(filesDir, "last.jpg").path)
    })
    Thread(loaded).start()
  }

  fun has(): Boolean = loaded?.get() != null

  fun show(activity: Activity) {
    val picture = loaded?.get() ?: return
    val decor = activity.window.decorView as ViewGroup
    // Laid out but not drawn: what loads below the picture must not take the graphics thread from the rest.
    val page = activity.findViewById<View>(android.R.id.content)
    page.visibility = View.INVISIBLE
    val cover = ImageView(activity)
    cover.scaleType = ImageView.ScaleType.FIT_XY
    cover.setImageBitmap(picture)
    cover.isClickable = true
    decor.addView(cover, ViewGroup.LayoutParams(-1, -1))
    cover.viewTreeObserver.registerFrameCommitCallback { Log.i("SPEEDMARK", "picture-drawn") }
    val main = Handler(Looper.getMainLooper())
    // Says what the page holds when the view that ends the picture is not found.
    main.postDelayed({
      val names = ArrayList<String>()
      var count = 0
      fun walk(view: View) {
        count += 1
        (view.tag as? String)?.let { names.add(it) }
        view.getTag(com.facebook.react.R.id.react_test_id)?.let { if (it != view.tag) names.add("id:$it") }
        if (view is ViewGroup) for (index in 0 until view.childCount) walk(view.getChildAt(index))
      }
      walk(decor)
      Log.i("SPEEDTREE", "$count views, page ${page.visibility}, cover ${cover.parent != null}: " + names.filter { it.contains("launch") || it.contains("message") }.take(20))
      Log.i("SPEEDTREE", names.take(60).toString())
    }, 6000)
    val look = object : Runnable {
      override fun run() {
        if (isLaunchDone(page)) {
          Log.i("SPEEDMARK", "picture-off")
          page.visibility = View.VISIBLE
          page.viewTreeObserver.registerFrameCommitCallback {
            Log.i("SPEEDMARK", "chat-drawn")
            main.post { decor.removeView(cover) }
          }
        } else {
          main.postDelayed(this, 16)
        }
      }
    }
    main.postDelayed(look, 8)
  }

  /** The app puts this view on its first screen once nothing covers the chat any more. */
  private fun isLaunchDone(view: View): Boolean {
    if ((view.tag ?: view.getTag(com.facebook.react.R.id.react_test_id)) == "launch-done") return true
    if (view !is ViewGroup) return false
    for (index in view.childCount - 1 downTo 0) if (isLaunchDone(view.getChildAt(index))) return true
    return false
  }

  fun save(activity: Activity) {
    val view: View = activity.window.decorView
    if (view.width == 0) return
    val picture = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
    PixelCopy.request(
      activity.window,
      picture,
      { result ->
        Log.i("SPEEDMARK", "picture-copied $result")
        if (result == PixelCopy.SUCCESS) {
          Thread {
            val temp = File(activity.filesDir, "last.tmp")
            temp.outputStream().use { picture.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            temp.renameTo(File(activity.filesDir, "last.jpg"))
            File(activity.filesDir, "last.look").writeText(look(activity))
            Log.i("SPEEDMARK", "picture-saved")
          }.start()
        }
      },
      Handler(Looper.getMainLooper()),
    )
  }
}

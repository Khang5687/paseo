

import android.app.Activity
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

  /** Reads the picture on its own thread while the rest of the app loads. */
  fun load(filesDir: File) {
    loaded = FutureTask(Callable { BitmapFactory.decodeFile(File(filesDir, "last.jpg").path) })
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
    // The lab says when the chat is ready, by making this file.
    val off = File(activity.filesDir, "picture-off")
    off.delete()
    val main = Handler(Looper.getMainLooper())
    val look = object : Runnable {
      override fun run() {
        if (off.exists()) {
          Log.i("SPEEDMARK", "picture-off")
          page.visibility = View.VISIBLE
          page.viewTreeObserver.registerFrameCommitCallback {
            Log.i("SPEEDMARK", "chat-drawn")
            main.post {
              cover.animate().alpha(0f).setDuration(120).withEndAction { decor.removeView(cover) }.start()
            }
          }
        } else {
          main.postDelayed(this, 50)
        }
      }
    }
    main.postDelayed(look, 50)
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
            Log.i("SPEEDMARK", "picture-saved")
          }.start()
        }
      },
      Handler(Looper.getMainLooper()),
    )
  }
}

package sh.paseo.scroll

import android.app.Activity
import android.content.Intent
import android.os.SystemClock
import android.text.InputType
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.widget.EditText
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.react.uimanager.DisplayMetricsHolder
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.views.scroll.ReactScrollView
import com.facebook.react.views.scroll.ReactScrollViewManager
import com.facebook.react.views.view.ReactViewGroup
import com.facebook.soloader.SoLoader
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * An input that mounts focused in the timeline, like a Run card's password box. React Native's
 * TextInput with autoFocus takes focus when it attaches to the window, and Fabric attaches a view
 * before it applies the view's layout.
 */
@RunWith(AndroidJUnit4::class)
class FocusedInputMountTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private var activity: Activity? = null

  @After fun finish() {
    activity?.finish()
  }

  @Test fun anInputThatMountsFocusedOnScreenKeepsTheOffset() {
    val timeline = openTimeline()

    timeline.mountFocusedInput(top = OFFSET + EDGE_Y)

    assertTrue("The input takes focus", timeline.inputHasFocus())
    assertEquals("Offset after the mount", OFFSET, timeline.settledScrollY())
  }

  @Test fun anInputThatMountsFocusedBelowTheViewportIsRevealed() {
    val timeline = openTimeline()

    timeline.mountFocusedInput(top = OFFSET + VIEWPORT + 400)

    assertTrue("The input takes focus", timeline.inputHasFocus())
    val offset = timeline.settledScrollY()
    assertTrue("Offset $offset scrolls down to the input", offset > OFFSET + 400)
  }

  private inner class Timeline(
    private val scroll: ReactScrollView,
    private val content: ReactViewGroup,
    private val context: ThemedReactContext,
    private val reactContext: MountingReactContext,
  ) {
    private var input: EditText? = null

    fun scrollTo(y: Int) {
      instrumentation.runOnMainSync { scroll.scrollTo(0, y) }
      awaitFrames(2)
    }

    // One Fabric mount: the view attaches first, and its layout comes later in the same batch.
    fun mountFocusedInput(top: Int) {
      instrumentation.runOnMainSync {
        reactContext.mount {
          val mounted = AutoFocusInput(context)
          input = mounted
          content.addView(mounted)
          mounted.measure(exact(WIDTH), exact(INPUT_HEIGHT))
          mounted.layout(0, top, WIDTH, top + INPUT_HEIGHT)
        }
      }
    }

    fun inputHasFocus(): Boolean {
      awaitFrames(2)
      var focused = false
      instrumentation.runOnMainSync { focused = input?.isFocused == true }
      return focused
    }

    fun settledScrollY(): Int {
      var previous = scrollY()
      repeat(60) {
        awaitFrames(3)
        val current = scrollY()
        if (current == previous) return current
        previous = current
      }
      throw AssertionError("Offset never settled")
    }

    private fun scrollY(): Int {
      var y = 0
      instrumentation.runOnMainSync { y = scroll.scrollY }
      return y
    }

    fun awaitFrames(count: Int) {
      repeat(count) {
        instrumentation.waitForIdleSync()
        SystemClock.sleep(16)
      }
    }
  }

  /**
   * Focuses itself on attach, as React Native's ReactEditText does for autoFocus. No input
   * connection: building one runs React Native's focus search through Fabric, which this context
   * does not run.
   */
  private class AutoFocusInput(context: ThemedReactContext) : EditText(context) {
    init {
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
    }

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? = null

    override fun onAttachedToWindow() {
      super.onAttachedToWindow()
      requestFocus()
    }
  }

  /** A timeline scrolled to [OFFSET] over laid-out content taller than the viewport. */
  private fun openTimeline(): Timeline {
    val started =
      instrumentation.startActivitySync(
        Intent(instrumentation.targetContext, Activity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    activity = started
    lateinit var timeline: Timeline
    instrumentation.runOnMainSync {
      DisplayMetricsHolder.initDisplayMetricsIfNotInitialized(started)
      SoLoader.init(started, OpenSourceMergedSoMapping)
      val reactContext = MountingReactContext(started.applicationContext)
      val context = ThemedReactContext(reactContext, started)
      val manager =
        PaseoScrollPackage().createViewManager(reactContext, ReactScrollViewManager.REACT_CLASS)
          as ReactScrollViewManager
      val scroll = manager.createViewInstance(context)
      val content = ReactViewGroup(context)
      scroll.addView(content)
      started.setContentView(
        FrameLayout(started).apply { addView(scroll, FrameLayout.LayoutParams(WIDTH, VIEWPORT)) }
      )
      // Fabric lays out React content; nothing in a React view group lays out its children itself.
      content.layout(0, 0, WIDTH, CONTENT_HEIGHT)
      timeline = Timeline(scroll, content, context, reactContext)
    }
    timeline.awaitFrames(2)
    timeline.scrollTo(OFFSET)
    assertEquals("Starts at the offset", OFFSET, timeline.settledScrollY())
    return timeline
  }

  private fun exact(size: Int) = View.MeasureSpec.makeMeasureSpec(size, View.MeasureSpec.EXACTLY)

  private companion object {
    const val WIDTH = 600
    const val VIEWPORT = 800
    const val CONTENT_HEIGHT = 6000
    const val OFFSET = 2400
    const val INPUT_HEIGHT = 120
    // Below the plain activity's action bar, which overlays the top of the window.
    const val EDGE_Y = 500
  }
}

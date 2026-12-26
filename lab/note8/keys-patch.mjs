// Lab only. keys-patch.mjs <android dir>: times a letter also when the keyboard app takes the key for itself, as the
// Google keyboard does on Android 16. From the key's own time stamp, seen before the keyboard, to the picture after the
// text of the box changed.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const [android] = process.argv.slice(2);
const activity = execFileSync("find", [`${android}/app/src/main/java`, "-name", "MainActivity.kt"], {
  encoding: "utf8",
}).trim();
let text = readFileSync(activity, "utf8");
const line = "class MainActivity : ReactActivity() {\n";
if (!text.includes(line)) throw new Error("no MainActivity");
text = text.replace(
  line,
  () => `${line}  override fun setContentView(view: android.view.View?) = super.setContentView(LabKeys(this).also { it.addView(view) })

  override fun setContentView(view: android.view.View?, params: android.view.ViewGroup.LayoutParams?) =
    super.setContentView(LabKeys(this).also { it.addView(view) }, params)

`,
);
text += `
class LabKeys(context: android.content.Context) : android.widget.FrameLayout(context) {
  private val keys = ArrayDeque<Long>()
  private var watched: android.widget.EditText? = null

  override fun dispatchKeyEventPreIme(event: android.view.KeyEvent): Boolean {
    if (event.action == android.view.KeyEvent.ACTION_DOWN && event.isPrintingKey) {
      keys.addLast(event.eventTime)
      val box = findFocus() as? android.widget.EditText
      if (box != null && box !== watched) {
        watched = box
        box.addTextChangedListener(object : android.text.TextWatcher {
          override fun beforeTextChanged(text: CharSequence?, start: Int, count: Int, after: Int) {}
          override fun onTextChanged(text: CharSequence?, start: Int, before: Int, count: Int) {}
          override fun afterTextChanged(text: android.text.Editable?) {
            val at = keys.removeFirstOrNull() ?: return
            box.viewTreeObserver.registerFrameCommitCallback {
              android.util.Log.i("SPEEDKEY", "\${android.os.SystemClock.uptimeMillis() - at}")
            }
            box.invalidate()
          }
        })
      }
    }
    return super.dispatchKeyEventPreIme(event)
  }
}
`;
writeFileSync(activity, text);

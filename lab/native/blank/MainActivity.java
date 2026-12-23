package lab.blank;

import android.app.Activity;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyEvent;
import android.widget.EditText;
import android.widget.ImageView;

/** The least an Android app can do: no library, no JavaScript, one saved picture or one text box. */
public class MainActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    if (getIntent().getBooleanExtra("letters", false)) {
      setContentView(new EditText(this));
      return;
    }
    Log.i("SPEEDMARK", "activity-create");
    ImageView picture = new ImageView(this);
    picture.setScaleType(ImageView.ScaleType.FIT_XY);
    picture.setImageBitmap(BitmapFactory.decodeFile("/data/local/tmp/last.jpg"));
    setContentView(picture);
    picture.getViewTreeObserver().registerFrameCommitCallback(() -> Log.i("SPEEDMARK", "first-frame"));
  }

  @Override
  public boolean dispatchKeyEvent(KeyEvent event) {
    if (event.getAction() == KeyEvent.ACTION_DOWN && event.isPrintingKey()) {
      long at = event.getEventTime();
      getWindow().getDecorView().getViewTreeObserver().registerFrameCommitCallback(
          () -> Log.i("SPEEDLETTER", "" + (SystemClock.uptimeMillis() - at)));
    }
    return super.dispatchKeyEvent(event);
  }
}

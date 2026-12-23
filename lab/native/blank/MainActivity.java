package lab.blank;

import android.app.Activity;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.util.Log;
import android.widget.ImageView;

/** The least an Android app can do: no library, no JavaScript, one saved picture on the screen. */
public class MainActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    Log.i("SPEEDMARK", "activity-create");
    ImageView picture = new ImageView(this);
    picture.setScaleType(ImageView.ScaleType.FIT_XY);
    picture.setImageBitmap(BitmapFactory.decodeFile("/data/local/tmp/last.jpg"));
    setContentView(picture);
    picture.getViewTreeObserver().registerFrameCommitCallback(() -> Log.i("SPEEDMARK", "first-frame"));
  }
}

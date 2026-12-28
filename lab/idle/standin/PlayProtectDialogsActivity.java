package com.google.android.finsky.protectdialogs.activity;

import android.app.Activity;
import android.os.Bundle;
import android.util.Log;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Rehearsal only: looks to a script like Google Play's question about a new app. Any button closes it. */
public class PlayProtectDialogsActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    setFinishOnTouchOutside(false);
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setPadding(60, 60, 60, 60);
    String[] texts = {
      getIntent().getStringExtra("title"),
      getIntent().getStringExtra("app"),
      "This app is unknown to Play Protect. To protect yourself and others, send it to Google for a security check."
    };
    for (String text : texts) {
      TextView view = new TextView(this);
      view.setText(text);
      box.addView(view);
    }
    for (String text : new String[] {"Always send unknown apps", "Send this time", "Don't send"}) {
      Button button = new Button(this);
      button.setText(text);
      button.setOnClickListener(
          view -> {
            Log.i("STANDIN", "BUTTON " + text);
            finish();
          });
      box.addView(button);
    }
    setContentView(box);
  }
}

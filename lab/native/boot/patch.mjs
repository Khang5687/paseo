// Lab only. patch.mjs <android dir> <variant>: marks in the log at each step of a native start, and for pic... the picture trial.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const [android, variant] = process.argv.slice(2);
const isPicture = variant.startsWith("pic");
const find = (name) =>
  execFileSync("find", [`${android}/app/src/main/java`, "-name", name], { encoding: "utf8" }).trim();
const mark = (name) => `    android.util.Log.i("SPEEDMARK", "${name}")\n`;
function edit(path, changes) {
  let text = readFileSync(path, "utf8");
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`${path}: no ${from}`);
    text = text.replace(from, () => to);
  }
  writeFileSync(path, text);
}
const app = find("MainApplication.kt");
const activity = find("MainActivity.kt");
if (isPicture) {
  const [packageLine] = /^package .*$/m.exec(readFileSync(app, "utf8"));
  const source = readFileSync(new URL("LastPicture.kt", import.meta.url), "utf8");
  writeFileSync(app.replace("MainApplication.kt", "LastPicture.kt"), packageLine + source);
}
const create = "    super.onCreate()\n";
const load = "    loadReactNative(this)\n";
const expo = "    ApplicationLifecycleDispatcher.onApplicationCreate(this)\n";
edit(app, [
  [create, mark("app-create") + (isPicture ? "    LastPicture.load(this)\n" : "") + create],
  [
    load,
    load +
      mark("native-libraries") +
      // The JavaScript engine starts on its own threads while Android still makes the window.
      (variant.startsWith("pre") ? "    reactHost.start()\n" : ""),
  ],
  [expo, expo + mark("app-created")],
]);
const activityCreate = "    super.onCreate(null)\n";
const activityStart = "  override fun onCreate(savedInstanceState: Bundle?) {\n";
const firstFrame = `    window.decorView.viewTreeObserver.registerFrameCommitCallback {\n  ${mark("first-frame")}    }\n`;
const pause = "  override fun onPause() {\n    LastPicture.save(this)\n    super.onPause()\n  }\n\n";
edit(activity, [
  [
    activityCreate,
    activityCreate + mark("activity-created") + (isPicture ? "    LastPicture.show(this)\n" : "") + firstFrame,
  ],
  [activityStart, (isPicture ? pause : "") + activityStart + mark("activity-create")],
]);
// How long a letter takes to get on the screen: from the key's own time stamp to the end of the picture that has it.
const activityClass = "class MainActivity : ReactActivity() {\n";
edit(activity, [
  [
    activityClass,
    `${activityClass}  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    if (event.action == android.view.KeyEvent.ACTION_DOWN && event.isPrintingKey) {
      val at = event.eventTime
      window.decorView.viewTreeObserver.registerFrameCommitCallback {
        android.util.Log.i("SPEEDLETTER", "\${android.os.SystemClock.uptimeMillis() - at}")
      }
    }
    return super.dispatchKeyEvent(event)
  }

`,
  ],
]);
// For the label word "warm": pushes, the engine's memory switch, and a line per drawn picture.
if (process.env.LABEL.includes("warm")) {
  const [packageLine] = /^package .*$/m.exec(readFileSync(app, "utf8"));
  const lab = readFileSync(new URL("LabStart.kt", import.meta.url), "utf8");
  writeFileSync(app.replace("MainApplication.kt", "LabStart.kt"), packageLine + lab);
  const factory = execFileSync(
    "node",
    ["-p", 'require.resolve("expo/package.json").replace("package.json", "android/src/main/java/expo/modules/ExpoReactHostFactory.kt")'],
    { cwd: android, encoding: "utf8" },
  ).trim();
  const copy = readFileSync(factory, "utf8")
    .replace(/^package .*$/m, packageLine)
    .replace("import java.lang.ref.WeakReference", "import expo.modules.ExpoModulesPackage\nimport java.lang.ref.WeakReference")
    .replace("object ExpoReactHostFactory", "object LabReactHostFactory")
    .replace("= HermesInstance()", "= HermesInstance(LabHost.oldGen)");
  if (!copy.includes("LabHost.oldGen")) throw new Error("no HermesInstance() in Expo's host factory");
  writeFileSync(app.replace("MainApplication.kt", "LabReactHostFactory.kt"), copy);
  edit(app, [["ExpoReactHostFactory.getDefaultReactHost(", "LabHost.make("]]);
  edit(activity, [[activityCreate, `${activityCreate}    LabFrames.watch(this)\n`]]);
  edit(`${android}/app/src/main/AndroidManifest.xml`, [
    ["</application>", '  <receiver android:name=".LabWake" android:exported="true"/>\n  </application>'],
  ]);
}
if (process.env.LABEL.includes("marks")) {
  const newIntent = "  override fun onNewIntent(intent: android.content.Intent) {\n";
  const [packageLine] = /^package .*$/m.exec(readFileSync(app, "utf8"));
  const ticks = readFileSync(new URL("LabTicks.kt", import.meta.url), "utf8");
  writeFileSync(app.replace("MainApplication.kt", "LabTicks.kt"), packageLine + ticks);
  edit(app, [[load, `${load}    LabTicks.listen()\n`]]);
  edit(activity, [
    [
      activityClass,
      `${activityClass}  override fun onResume() {
    super.onResume()
    android.util.Log.i("SPEEDMARK", "resumed")
  }

`,
    ],
    [
      newIntent,
      `${newIntent}    if (intent.hasExtra("google.message_id")) LabTicks.start(application as com.facebook.react.ReactApplication)\n`,
    ],
  ]);
}
if (process.env.LABEL.includes("pushproof")) {
  const [packageLine] = /^package .*$/m.exec(readFileSync(app, "utf8"));
  const proof = readFileSync(new URL("../push/ProofPush.kt", import.meta.url), "utf8");
  writeFileSync(app.replace("MainApplication.kt", "ProofPush.kt"), packageLine + proof);
  edit(`${android}/app/src/main/AndroidManifest.xml`, [
    [
      "</application>",
      `  <receiver android:name=".ProofReceiver" android:exported="true" android:permission="com.google.android.c2dm.permission.SEND">
      <intent-filter android:priority="-1"><action android:name="com.google.android.c2dm.intent.RECEIVE"/></intent-filter>
    </receiver>
    <service android:name=".ProofJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false"/>
  </application>`,
    ],
  ]);
}
const splash = "SplashScreenManager.registerOnActivity(this)";
if (isPicture)
  edit(activity, [[splash, `if (LastPicture.has()) setTheme(R.style.AppTheme) else ${splash}`]]);
console.log(readFileSync(activity, "utf8").split("\n").slice(0, 60).join("\n"));

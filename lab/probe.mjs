import { writeFileSync } from "node:fs";
import { adb, findGlass, nodes, picture, press, readKeys, shell, sleep, touch } from "./phone.mjs";
const say = (what, value) => console.log(what, typeof value === "string" ? value.trim() : JSON.stringify(value));
say("ime", shell("settings get secure default_input_method"));
say("locale", shell("getprop persist.sys.locale"));
shell("am start -a android.intent.action.INSERT -t vnd.android.cursor.dir/contact");
await sleep(8000);
picture("p1-editor");
const fields = () => nodes().filter((n) => n.cls === "android.widget.EditText");
say("fields", fields());
const field = fields()[0];
await findGlass(field);
await sleep(3000);
say("tool", shell("dumpsys input | grep -i 'tooltype' | sort | uniq -c | head"));
picture("p2-keyboard");
readKeys();
const text = () => fields().map((n) => n.text);
await sleep(1000);
for (const letters of ["vieejt", " ", "qwertyuiop", " ", "asdfghjkl", " ", "zxcvbnm"]) {
  say(`typed ${letters}`, press(letters).map((t, i, all) => Math.round(t - all[0])));
  await sleep(1200);
  say("  shows", text());
  writeFileSync(`/tmp/out/im-${letters.trim() || "space"}.txt`, shell("dumpsys input_method"));
  writeFileSync(`/tmp/out/top-${letters.trim() || "space"}.txt`, shell("dumpsys activity top"));
  writeFileSync(`/tmp/out/ime-${letters.trim() || "space"}.txt`, shell("dumpsys activity service com.google.android.inputmethod.latin"));
  picture(`p3-${letters.trim() || "space"}`);
}
const at = { x: field.x, y: field.y };
for (const gap of [40, 60, 100, 150]) say(`two taps ${gap}`, touch([{ at, down: 0, up: gap / 2 }, { at, down: gap, up: gap * 1.5 }]).map((t, i, all) => Math.round(t - all[0])));

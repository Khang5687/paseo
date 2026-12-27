import { writeFileSync } from "node:fs";
import { OUT, adb, findGlass, nodes, picture, press, readKeys, shell, sleep, unfinished } from "./phone.mjs";
const say = (what, value) => console.log(what, typeof value === "string" ? value.trim() : JSON.stringify(value));
const fields = () => nodes().filter((n) => n.cls === "android.widget.EditText");
async function look(name) {
  shell("am force-stop com.google.android.contacts");
  shell("am start -a android.intent.action.INSERT -t vnd.android.cursor.dir/contact");
  await sleep(8000);
  await findGlass(fields()[0]);
  await sleep(4000);
  picture(`${name}-keyboard`);
  readKeys();
  for (const letters of ["hello", " ", "nice"]) {
    press(letters);
    await sleep(1500);
    say(`${name} ${letters}`, { shows: fields()[0].text, unfinished: unfinished() });
    picture(`${name}-${letters.trim() || "space"}`);
  }
}
async function restart(locale) {
  shell(`setprop persist.sys.locale ${locale}; setprop sys.boot_completed 0; stop; sleep 3; start`);
  shell('while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done');
  await sleep(45_000);
  shell("wm dismiss-keyguard");
}
adb("install", "/tmp/heli.apk");
say("imes", shell("ime list -s -a"));
const heli = shell("ime list -s -a").split("\n").find((id) => id.includes("helium"));
shell(`ime enable ${heli}`);
shell(`ime set ${heli}`);
await look("heli");
writeFileSync(`${OUT}/heli-ime.txt`, shell("dumpsys input_method"));
shell("ime set com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME");
await restart("en-US");
await look("gboard-en");

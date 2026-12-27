// Lab only. The app writes down what its message box and Send do, with the time. Run at the repo's root.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
function patch(file, ...pairs) {
  let code = readFileSync(file, "utf8");
  for (const [from, to] of pairs) {
    if (code.split(from).length !== 2) throw new Error(`${file}: not once: ${from}`);
    code = code.replace(from, () => to);
  }
  writeFileSync(file, code);
}
const log = (what, value) => `globalThis.__lab?.(${JSON.stringify(what)}, ${value});`;
patch(
  "packages/app/src/components/ui/text-input/text-input.native.tsx",
  ["        // Soft and hardware keyboards type", `        ${log("change", "nextText")}\n        // Soft and hardware keyboards type`],
  readFileSync("packages/app/src/components/ui/text-input/text-input.native.tsx", "utf8").includes("const replaceText = useCallback")
    ? ["        textRef.current = nextText;\n        bumpTextRevision();\n        // The new", `        textRef.current = nextText;\n        ${log("replace", "nextText")}\n        bumpTextRevision();\n        // The new`]
    : ["          textRef.current = nextText;\n          bumpTextRevision();\n          if", `          textRef.current = nextText;\n          ${log("replace", "nextText")}\n          bumpTextRevision();\n          if`],
  // The build with last-words.ts has a second way to empty the box.
  ...(readFileSync("packages/app/src/components/ui/text-input/text-input.native.tsx", "utf8").includes("leftBehindTextRef")
    ? [
        ["            textRef.current = \"\";\n", `            textRef.current = "";\n            ${log("reset", '""')}\n`],
        ["        leftBehindTextRef.current = text;\n", `        leftBehindTextRef.current = text;\n        ${log("late", "text")}\n`],
        ["        onBlur?.(event);\n", `        onBlur?.(event);\n        ${log("phone let go at", "Math.round(event.timeStamp - lastWordsRef.current?.pressedAt)")}\n`],
      ]
    : [["          textRef.current = \"\";\n", `          textRef.current = "";\n          ${log("reset", '""')}\n`]]),
);
const input = "packages/app/src/composer/input/input.tsx";
// #685 writes the line a little differently.
const sent = [
  "        sendTapGuard?.sent();\n        pressSend",
  "        sendTapGuard.sent();\n        handleDefault",
  "      sendTapGuard?.sent();\n      handleDefault",
].find((line) => readFileSync(input, "utf8").includes(line));
patch(input, [sent, `      ${log("send", 'textInputRef.current?.getText() ?? ""')}\n${sent}`]);
const box = "packages/app/src/components/ui/text-input/text-input.native.tsx";
const drop = "            resetTextRef.current = nextText;\n";
if (readFileSync(box, "utf8").includes(drop)) patch(box, [drop, `            ${log("dropped", "nextText")}\n${drop}`]);
patch("packages/app/src/composer/input/use-send-tap-guard.ts", [
  "if (guard.allowsPress()) press",
  `${log("other button", "guard.allowsPress()")}\n      if (guard.allowsPress()) press`,
]);
const words = "packages/app/src/components/ui/text-input/last-words.ts";
if (existsSync(words))
  patch(
    words,
    ["    this.isLettingGo = true;\n", `    this.isLettingGo = true;\n    ${log("letting go", '""')}\n`],
    ["    this.timer = setTimeout(this.letGo, isAndroid() ? LAST_LETTER_MS : 0);\n", `    this.timer = setTimeout(this.letGo, isAndroid() ? LAST_LETTER_MS : 0);\n    ${log("app heard the press after", "Math.round(performance.now() - pressedAt)")}\n`],
    ["    const isOfNext", `    ${log("phone got it at", "Math.round(reportedAt - this.pressedAt)")}\n    const isOfNext`],
    [`"keyboardWillHide", handleClosing)`, `"keyboardWillHide", () => { ${log("will hide", "Math.round(performance.now() - this.pressedAt)")} handleClosing(); })`],
    ["this.setTimer(this.letGo, CLOSE_LIMIT_MS)", `this.setTimer(() => { ${log("no sign", "Math.round(performance.now() - this.pressedAt)")} this.letGo(); }, CLOSE_LIMIT_MS)`],
    [`AppState.addEventListener("change", this.end)`, `AppState.addEventListener("change", (state) => { ${log("left the app", "`${state} ${Math.round(performance.now() - this.pressedAt)}`")} this.end(); })`],
    ["    this.isOver = true;\n", `    this.isOver = true;\n    ${log("heard", "this.text")}\n`],
  );

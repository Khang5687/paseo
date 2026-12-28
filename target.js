// A window made as Paseo makes its own (or a plain one), and other apps' windows laid over it.
const { app, BrowserWindow } = require("electron");
const { spawn, execFileSync } = require("node:child_process");
const { writeFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PAGE = `<body style="background:#fff"><h1 id=h>target</h1><script>
let n=0;(function f(){n++;requestAnimationFrame(f)})();
setInterval(()=>{globalThis.fps=n;n=0},1000);
globalThis.log=[];document.addEventListener("visibilitychange",()=>log.push([Math.round(performance.now()),document.visibilityState]));
</script>`;

app.whenReady().then(async () => {
  mkdirSync("out", { recursive: true });
  for (const kind of ["paseo", "big", "big-hidden-once"]) {
    const win = new BrowserWindow({
      x: 100,
      y: 60,
      width: 800,
      height: 560,
      backgroundColor: "#ffffff",
      ...(kind !== "plain"
        ? { show: false, titleBarStyle: "hidden", titleBarOverlay: true, trafficLightPosition: { x: 16, y: 14 } }
        : {}),
      webPreferences: { webviewTag: kind !== "plain" },
    });
    await win.loadURL(`data:text/html,${encodeURIComponent(PAGE)}`);
    win.show();
    if (kind.startsWith("big")) {
      win.setPosition(0, 31);
      win.setContentSize(1440, 900);
    }
    if (kind === "big-hidden-once") {
      await wait(2000);
      win.hide();
      await wait(3000);
      win.show();
    }
    console.log("BOUNDS", kind, JSON.stringify(win.getBounds()));
    app.focus({ steal: true });
    win.focus();
    await wait(3000);
    const look = async (what) => {
      const state = await win.webContents.executeJavaScript(
        "({ visibility: document.visibilityState, focus: document.hasFocus(), fps: globalThis.fps, log: globalThis.log.splice(0) })",
      );
      console.log("LOOK", kind, "|", what, "|", JSON.stringify(state));
    };
    await look("alone");
    for (const cover of [
      ...(kind === "paseo" ? ["electron-frameless"] : []),
      "electron-huge",
      "native-huge",
      "electron-screen",
    ]) {
      const child = cover.startsWith("native")
        ? spawn("./cover", [cover], { stdio: "inherit" })
        : spawn(process.execPath, [path.join(__dirname, "cover"), cover], { stdio: "inherit" });
      await wait(9000);
      await look(cover);
      try {
        execFileSync("screencapture", ["-x", `out/${kind}-${cover}.png`]);
      } catch {}
      child.kill("SIGKILL");
      await wait(3000);
      await look(`${cover}, gone`);
    }
    win.minimize();
    await wait(3000);
    await look("minimized");
    win.destroy();
  }
  writeFileSync("out/done", "");
  app.exit(0);
});
app.on("window-all-closed", () => {});

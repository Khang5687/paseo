const { app, powerMonitor, BrowserWindow } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const t0 = Date.now();
const say = (s) => fs.appendFileSync("log.txt", `${((Date.now() - t0) / 1000).toFixed(1)} ${s}\n`);
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 300, height: 200 });
  win.loadURL("data:text/html,lab");
  for (const e of ["suspend", "resume", "lock-screen", "unlock-screen", "user-did-become-active", "user-did-resign-active"])
    powerMonitor.on(e, () => say(`EVENT ${e}`));
  let last = "";
  setInterval(() => {
    const at = Date.now();
    execFile("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"], { timeout: 2000, maxBuffer: 8e6 }, (error, out) => {
      const users = out.slice(out.indexOf("<key>IOConsoleUsers</key>"));
      const line = `front=${win.isFocused()} idleState=${powerMonitor.getSystemIdleState(3600)} ioregLocked=${/<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(users)} error=${!!error}`;
      if (line !== last) say(`${line} idle=${powerMonitor.getSystemIdleTime()} took=${Date.now() - at}ms`);
      last = line;
    });
  }, 500);
  say("started");
});

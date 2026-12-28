const { app, BrowserWindow } = require("electron");
const kind = process.argv.at(-1);
app.whenReady().then(async () => {
  const bounds =
    kind === "electron-half"
      ? { x: 500, y: 60, width: 400, height: 560 }
      : { x: 60, y: 32, width: 900, height: 640 };
  const win = new BrowserWindow({
    ...bounds,
    backgroundColor: "#335577",
    ...(kind === "electron-titled" ? {} : { frame: false }),
    ...(kind === "electron-square" ? { roundedCorners: false } : {}),
    ...(kind === "electron-fullscreen" ? { frame: true, fullscreen: true } : {}),
  });
  await win.loadURL("data:text/html,<body style='background:%23335577'>cover");
  app.focus({ steal: true });
  win.focus();
});

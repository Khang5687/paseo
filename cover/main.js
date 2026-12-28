const { app, BrowserWindow } = require("electron");
const kind = process.argv.at(-1);
app.whenReady().then(async () => {
  const bounds =
    kind === "electron-half"
      ? { x: 500, y: 60, width: 400, height: 560 }
      : { x: 60, y: 32, width: 900, height: 640 };
  if (kind === "electron-huge") Object.assign(bounds, { x: -20, y: 11, width: 1064, height: 737 });
  if (kind === "electron-screen") Object.assign(bounds, { x: 0, y: 31, width: 1024, height: 737 });
  const win = new BrowserWindow({
    ...bounds,
    enableLargerThanScreen: true,
    backgroundColor: "#335577",
    ...(kind === "electron-titled" ? {} : { frame: false }),
    ...(kind === "electron-square" ? { roundedCorners: false } : {}),
    ...(kind === "electron-fullscreen" ? { frame: true, fullscreen: true } : {}),
  });
  win.setBounds(bounds);
  console.log("COVER", kind, JSON.stringify(win.getBounds()));
  await win.loadURL("data:text/html,<body style='background:%23335577'>cover");
  app.focus({ steal: true });
  win.focus();
});

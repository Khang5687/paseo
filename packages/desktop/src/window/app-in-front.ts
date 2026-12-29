import { app, BrowserWindow } from "electron";

/** Off the Mac the app always counts as in front. */
export function isAppInFront(): boolean {
  return process.platform !== "darwin" || app.isActive();
}

/**
 * Tells every window when another Mac app comes in front of this one, and when this one is back.
 * A window's own `blur` cannot tell: it also comes when another window of this app takes the focus.
 */
export function setupAppInFrontEvents(): void {
  if (process.platform !== "darwin") return;
  const tellWindows = (inFront: boolean) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      win.webContents.send("paseo:event:app-in-front", inFront);
    }
  };
  app.on("did-resign-active", () => tellWindows(false));
  app.on("did-become-active", () => tellWindows(true));
}

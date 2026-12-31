import { execFile } from "node:child_process";
import { powerMonitor } from "electron";

/** Each logged-in user has an entry in the registry. macOS leaves the lock key out of an unlocked one. */
export function isSessionLocked(registry: string, userId: number): boolean {
  const user = new RegExp(`<key>kCGSSessionUserIDKey</key>\\s*<integer>${userId}</integer>`);
  return registry
    .slice(registry.indexOf("<key>IOConsoleUsers</key>"))
    .split("</dict>")
    .some(
      (session) =>
        user.test(session) && /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(session),
    );
}

// On macOS getSystemIdleState does not ask the system: it repeats the last lock event it heard, and
// macOS may hold those back while another app is in front.
function isMacLocked(): Promise<boolean | null> {
  return new Promise((resolve) => {
    execFile(
      "/usr/sbin/ioreg",
      ["-n", "Root", "-d1", "-a"],
      { timeout: 2_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error?.killed) resolve(null);
        else resolve(!error && isSessionLocked(stdout, process.getuid?.() ?? -1));
      },
    );
  });
}

/** False when the system does not say. Null when it is too slow, as just after a wake-up. */
export async function isScreenLocked(): Promise<boolean | null> {
  if (process.platform === "darwin") return isMacLocked();
  return powerMonitor.getSystemIdleState(1) === "locked";
}

import { afterEach, describe, expect, it, vi } from "vitest";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ powerMonitor: {} }));
vi.mock("node:child_process", () => ({ execFile }));

import { isScreenLocked, isSessionLocked } from "./screen-lock";

describe("isScreenLocked on macOS", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["took too long", Object.assign(new Error("timeout"), { killed: true }), null],
    ["cannot run", Object.assign(new Error("ENOENT"), { killed: false }), false],
  ])("when ioreg %s: %s", async (_case, error, locked) => {
    vi.stubGlobal("process", { ...process, platform: "darwin", getuid: () => 501 });
    execFile.mockImplementation((_file, _args, _options, done) => done(error, ""));
    expect(await isScreenLocked()).toBe(locked);
  });
});

describe("isSessionLocked", () => {
  const session = (userId: number, locked: boolean) =>
    `<dict>${locked ? "<key>CGSSessionScreenIsLocked</key>\n<true/>" : ""}
    <key>kCGSSessionUserIDKey</key>\n<integer>${userId}</integer></dict>`;
  const registry = (...sessions: string[]) =>
    `<plist><dict><key>IOConsoleUsers</key>\n<array>${sessions.join("\n")}</array></dict></plist>`;

  it("reads the lock of this user", () => {
    expect(isSessionLocked(registry(session(501, true)), 501)).toBe(true);
    expect(isSessionLocked(registry(session(501, false)), 501)).toBe(false);
  });

  it("leaves out the lock of another user on the same computer", () => {
    expect(isSessionLocked(registry(session(501, false), session(502, true)), 501)).toBe(false);
  });

  it("counts as unlocked when the system does not say", () => {
    expect(isSessionLocked("", 501)).toBe(false);
  });
});

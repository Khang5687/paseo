import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseSttySecretInput,
  SecretInputWatcher,
  type SecretInput,
} from "./terminal-secret-input.js";

const LINUX_COOKED = [
  "speed 38400 baud; rows 24; columns 80; line = 0;",
  "intr = ^C; quit = ^\\; erase = ^?; kill = ^U; eof = ^D; eol = <undef>; min = 1; time = 0;",
  "-parenb -parodd -cmspar cs8 -hupcl -cstopb cread -clocal -crtscts",
  "-ignbrk -brkint -ignpar -parmrk -inpck -istrip -inlcr -igncr icrnl ixon -ixoff iutf8",
  "opost -olcuc -ocrnl onlcr -onocr -onlret -ofill -ofdel nl0 cr0 tab0 bs0 vt0 ff0",
  "isig icanon iexten echo echoe echok -echonl -noflsh -xcase -tostop -echoprt echoctl echoke",
].join("\n");

const MACOS_PASSWORD = [
  "speed 38400 baud; 24 rows; 80 columns;",
  "lflags: icanon isig iexten -echo echoe -echok echoke -echonl echoctl",
  "\t-echoprt -altwerase -noflsh -tostop -flusho pendin -nokerninfo",
  "iflags: -istrip icrnl -inlcr -igncr ixon -ixoff ixany imaxbel iutf8",
  "cchars: discard = ^O; dsusp = ^Y; eof = ^D; eol = <undef>;",
].join("\n");

describe("parseSttySecretInput", () => {
  it("reads a visible line when echo is on in canonical mode", () => {
    expect(parseSttySecretInput(LINUX_COOKED)).toBe(false);
  });

  it("reads a hidden line when echo is off in canonical mode", () => {
    expect(parseSttySecretInput(LINUX_COOKED.replace(" echo ", " -echo "))).toBe(true);
    expect(parseSttySecretInput(MACOS_PASSWORD)).toBe(true);
  });

  it("cannot tell in raw mode, where a line editor or relay turns echo off for every key", () => {
    const raw = LINUX_COOKED.replace(" icanon ", " -icanon ").replace(" echo ", " -echo ");
    expect(parseSttySecretInput(raw)).toBeNull();
  });

  it("cannot tell from output without the flags", () => {
    expect(parseSttySecretInput("stty: /dev/pts/9: No such file or directory")).toBeNull();
  });
});

describe("SecretInputWatcher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the newest read when an earlier one answers last", async () => {
    vi.useFakeTimers();
    const answers: Array<(value: SecretInput) => void> = [];
    const changes: SecretInput[] = [];
    const watcher = new SecretInputWatcher({
      read: () => new Promise((resolve) => answers.push(resolve)),
      onChange: (value) => changes.push(value),
    });

    const first = watcher.refresh();
    const second = watcher.refresh();
    answers[1](true);
    await second;
    answers[0](false);
    await first;

    expect(changes).toEqual([true]);
    watcher.dispose();
  });

  it("coalesces a burst of output into one look", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const watcher = new SecretInputWatcher({
      read: async () => {
        reads += 1;
        return true;
      },
      onChange: () => {},
    });

    for (let chunk = 0; chunk < 20; chunk += 1) watcher.poke();
    await vi.advanceTimersByTimeAsync(100);
    expect(reads).toBe(1);
    watcher.dispose();
  });
});

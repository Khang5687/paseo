import { describe, expect, test } from "vitest";
import { configurationEnvironment, daemonLaunchEnvironment } from "./config-environment.js";

describe("daemonLaunchEnvironment", () => {
  const appDir = "/tmp/.mount_Paseo-abcdef";

  test("strips AppImage runtime variables in both managed and deployment modes", () => {
    const inputEnv: NodeJS.ProcessEnv = {
      APPIMAGE: "/home/user/app/Paseo-x86_64.AppImage",
      APPDIR: appDir,
      ARGV0: "/home/user/app/Paseo-x86_64.AppImage",
      OWD: "/home/user",
      APPIMAGE_LIBRARY_PATH: `${appDir}/usr/lib`,
      PATH: `${appDir}:${appDir}/usr/sbin:/usr/local/bin:/usr/bin`,
      LD_LIBRARY_PATH: `${appDir}/usr/lib:/opt/lib`,
      XDG_DATA_DIRS: `${appDir}/usr/share:/usr/local/share`,
      GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
      PASEO_LOG_LEVEL: "debug",
    };

    for (const mode of ["managed", "deployment"] as const) {
      const result = daemonLaunchEnvironment({
        env: inputEnv,
        home: "/home/user/.paseo",
        mode,
        desktopManaged: mode === "managed",
        platform: "linux",
      });

      expect("APPIMAGE" in result).toBe(false);
      expect("APPDIR" in result).toBe(false);
      expect("ARGV0" in result).toBe(false);
      expect("OWD" in result).toBe(false);
      expect("APPIMAGE_LIBRARY_PATH" in result).toBe(false);
      expect(result.PATH).toBe("/usr/local/bin:/usr/bin");
      expect(result.LD_LIBRARY_PATH).toBe("/opt/lib");
      expect(result.XDG_DATA_DIRS).toBe("/usr/local/share");
      expect("GSETTINGS_SCHEMA_DIR" in result).toBe(false);
      expect(result.PASEO_HOME).toBe("/home/user/.paseo");
      if (mode === "managed") {
        expect(result.PASEO_DESKTOP_MANAGED).toBe("1");
        expect(result.PASEO_LOG_LEVEL).toBeUndefined();
      } else {
        expect(result.PASEO_DESKTOP_MANAGED).toBeUndefined();
        expect(result.PASEO_LOG_LEVEL).toBe("debug");
      }
    }
  });

  test.each(["Paseo.desktop", "paseo-desktop.desktop"])(
    "keeps the desktop identity %s out of a Linux managed daemon",
    (identity) => {
      const inputEnv = {
        CHROME_DESKTOP: identity,
        PASEO_DESKTOP_SANDBOX_REASON: "user namespaces available",
        PATH: "/usr/bin",
      };
      const result = daemonLaunchEnvironment({
        env: inputEnv,
        home: "/home/user/.paseo",
        mode: "managed",
        desktopManaged: true,
        platform: "linux",
      });

      expect(result.CHROME_DESKTOP).toBeUndefined();
      expect(result.PASEO_DESKTOP_SANDBOX_REASON).toBeUndefined();
      expect(result.PATH).toBe("/usr/bin");
      expect(result.PASEO_DESKTOP_MANAGED).toBe("1");
      expect(inputEnv.CHROME_DESKTOP).toBe(identity);
    },
  );

  test("preserves an unrelated Chromium desktop identity", () => {
    const result = daemonLaunchEnvironment({
      env: { CHROME_DESKTOP: "chromium.desktop" },
      home: "/home/user/.paseo",
      mode: "deployment",
      platform: "linux",
    });
    expect(result.CHROME_DESKTOP).toBe("chromium.desktop");
  });

  test("preserves user ARGV0 without APPIMAGE or APPDIR", () => {
    const result = daemonLaunchEnvironment({
      env: {
        ARGV0: "/usr/local/bin/custom-wrapper",
        PATH: "/usr/bin",
      },
      home: "/home/user/.paseo",
      mode: "managed",
      platform: "linux",
    });

    expect(result.ARGV0).toBe("/usr/local/bin/custom-wrapper");
    expect(result.PATH).toBe("/usr/bin");
  });

  test("is a no-op on non-Linux platforms", () => {
    const darwinAppDir = "/tmp/.mount_Paseo-darwin";
    const result = daemonLaunchEnvironment({
      env: {
        APPIMAGE: "/Applications/Paseo.AppImage",
        APPDIR: darwinAppDir,
        ARGV0: "/Applications/Paseo.AppImage",
        PATH: `${darwinAppDir}:/usr/bin`,
      },
      home: "/Users/me/.paseo",
      mode: "managed",
      platform: "darwin",
    });

    expect(result.APPIMAGE).toBe("/Applications/Paseo.AppImage");
    expect(result.APPDIR).toBe(darwinAppDir);
    expect(result.ARGV0).toBe("/Applications/Paseo.AppImage");
    expect(result.PATH).toBe(`${darwinAppDir}:/usr/bin`);
  });
});

describe("configurationEnvironment ElevenLabs", () => {
  test("lets the key and voice settings through to the speech config", () => {
    const env = configurationEnvironment({
      ELEVENLABS_API_KEY: "xi-key",
      ELEVENLABS_VOICE_ID: "voice",
      ELEVENLABS_BASE_URL: "http://127.0.0.1:1",
      SOMETHING_ELSE: "x",
    });

    expect(env).toMatchObject({
      ELEVENLABS_API_KEY: "xi-key",
      ELEVENLABS_VOICE_ID: "voice",
      ELEVENLABS_BASE_URL: "http://127.0.0.1:1",
    });
    expect("SOMETHING_ELSE" in env).toBe(false);
  });

  test("a managed launch drops the voice settings but keeps the key", () => {
    const result = daemonLaunchEnvironment({
      env: { ELEVENLABS_API_KEY: "xi-key", ELEVENLABS_VOICE_ID: "voice" },
      home: "/home/user/.paseo",
      mode: "managed",
      platform: "linux",
    });

    expect(result.ELEVENLABS_API_KEY).toBe("xi-key");
    expect(result.ELEVENLABS_VOICE_ID).toBeUndefined();
  });
});

describe("configurationEnvironment OpenRouter", () => {
  test("lets the key and base URL through to the speech config", () => {
    const env = configurationEnvironment({
      OPENROUTER_API_KEY: "or-key",
      OPENROUTER_BASE_URL: "http://127.0.0.1:1/v1",
      SOMETHING_ELSE: "x",
    });

    expect(env).toMatchObject({
      OPENROUTER_API_KEY: "or-key",
      OPENROUTER_BASE_URL: "http://127.0.0.1:1/v1",
    });
    expect("SOMETHING_ELSE" in env).toBe(false);
  });

  test("a managed launch drops the base URL but keeps the key", () => {
    const result = daemonLaunchEnvironment({
      env: { OPENROUTER_API_KEY: "or-key", OPENROUTER_BASE_URL: "http://127.0.0.1:1/v1" },
      home: "/home/user/.paseo",
      mode: "managed",
      platform: "linux",
    });

    expect(result.OPENROUTER_API_KEY).toBe("or-key");
    expect(result.OPENROUTER_BASE_URL).toBeUndefined();
  });
});

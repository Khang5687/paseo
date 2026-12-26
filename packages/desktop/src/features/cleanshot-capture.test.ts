import { describe, expect, it, vi } from "vitest";
import { CLEANSHOT_CAPTURE_AREA_URL, openCleanShotCapture } from "./cleanshot-capture.js";

function deps(overrides: Partial<Parameters<typeof openCleanShotCapture>[0]> = {}) {
  return {
    platform: "darwin" as NodeJS.Platform,
    applicationNameForProtocol: vi.fn(() => "CleanShot X"),
    openExternal: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("openCleanShotCapture", () => {
  it("opens CleanShot's area picker", async () => {
    const input = deps();

    await expect(openCleanShotCapture(input)).resolves.toEqual({ status: "opened" });
    expect(input.openExternal).toHaveBeenCalledWith(CLEANSHOT_CAPTURE_AREA_URL);
  });

  it("reports CleanShot missing without opening anything when no app handles the URL", async () => {
    const input = deps({ applicationNameForProtocol: vi.fn(() => "") });

    await expect(openCleanShotCapture(input)).resolves.toEqual({ status: "not-found" });
    expect(input.openExternal).not.toHaveBeenCalled();
  });

  it("reports CleanShot missing off macOS", async () => {
    const input = deps({ platform: "linux" });

    await expect(openCleanShotCapture(input)).resolves.toEqual({ status: "not-found" });
    expect(input.openExternal).not.toHaveBeenCalled();
  });

  it("reports a failed open", async () => {
    const input = deps({
      openExternal: vi.fn(async () => {
        throw new Error("LSOpen failed");
      }),
    });

    await expect(openCleanShotCapture(input)).resolves.toEqual({
      status: "failed",
      message: "LSOpen failed",
    });
  });
});

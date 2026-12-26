import { describe, expect, it } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { resolveThinkingSoundEnabled } from "@/voice/thinking-sound";

function configWith(thinkingSound: boolean | undefined): MutableDaemonConfig {
  return {
    features: { voiceMode: { thinkingSound } },
  } as unknown as MutableDaemonConfig;
}

describe("resolveThinkingSoundEnabled", () => {
  it("keeps the tone on a host that does not have the setting", () => {
    expect(resolveThinkingSoundEnabled({ supported: false, config: null })).toBe(true);
    expect(resolveThinkingSoundEnabled({ supported: false, config: configWith(false) })).toBe(true);
  });

  it("is off while the config of a host with the setting has not loaded", () => {
    expect(resolveThinkingSoundEnabled({ supported: true, config: null })).toBe(false);
  });

  it("follows the setting, off by default", () => {
    expect(resolveThinkingSoundEnabled({ supported: true, config: configWith(undefined) })).toBe(
      false,
    );
    expect(resolveThinkingSoundEnabled({ supported: true, config: configWith(false) })).toBe(false);
    expect(resolveThinkingSoundEnabled({ supported: true, config: configWith(true) })).toBe(true);
  });
});

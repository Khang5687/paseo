import { describe, expect, it } from "vitest";
import { offersVoiceMode, showsVoiceModeBesidePrimary } from "./voice-mode-offer";

describe("offersVoiceMode", () => {
  it("offers voice on the new-chat screen before the agent exists", () => {
    expect(
      offersVoiceMode({
        showVoice: true,
        isVoiceModeForAgent: false,
        hasAgent: false,
        startsNewChat: true,
      }),
    ).toBe(true);
  });

  it("offers no voice before the agent exists anywhere else", () => {
    expect(
      offersVoiceMode({
        showVoice: true,
        isVoiceModeForAgent: false,
        hasAgent: false,
        startsNewChat: false,
      }),
    ).toBe(false);
  });

  it("offers no voice on a composer without voice, the terminal launch", () => {
    expect(
      offersVoiceMode({
        showVoice: false,
        isVoiceModeForAgent: false,
        hasAgent: false,
        startsNewChat: true,
      }),
    ).toBe(false);
  });
});

describe("showsVoiceModeBesidePrimary", () => {
  it("puts the disc beside Send on the new-chat screen while nothing is typed", () => {
    expect(
      showsVoiceModeBesidePrimary({
        primaryActionKind: "send",
        allowEmptySubmit: true,
        hasSendableContent: false,
      }),
    ).toBe(true);
  });

  it("hides the disc on the new-chat screen once there is something to send", () => {
    expect(
      showsVoiceModeBesidePrimary({
        primaryActionKind: "send",
        allowEmptySubmit: true,
        hasSendableContent: true,
      }),
    ).toBe(false);
  });

  it("keeps the disc beside Stop during a run", () => {
    expect(
      showsVoiceModeBesidePrimary({
        primaryActionKind: "active",
        allowEmptySubmit: false,
        hasSendableContent: true,
      }),
    ).toBe(true);
  });

  it("lets the disc take the trailing spot in an idle chat", () => {
    expect(
      showsVoiceModeBesidePrimary({
        primaryActionKind: "voiceMode",
        allowEmptySubmit: false,
        hasSendableContent: false,
      }),
    ).toBe(false);
  });
});

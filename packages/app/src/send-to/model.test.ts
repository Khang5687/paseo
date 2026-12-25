import {
  assert as assertProperty,
  boolean,
  constantFrom,
  property,
  record,
  uniqueArray,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import type { FileDevice } from "@getpaseo/client/internal/daemon-client";
import { withPhoneArrays } from "@/test/phone-arrays";
import { fileNameOf, listSendTargets } from "./model";

const device = (deviceId: string, name: string, reachable: boolean): FileDevice => ({
  deviceId,
  name,
  kind: "phone",
  reachable,
  lastSeenAt: "2026-11-26T00:00:00.000Z",
});

const NAMES = ["iPad", "Pixel", "Mac app", "OnePlus 12", "Web browser", "Ảnh cưới", ""];
const anyDevices = uniqueArray(
  record({ name: constantFrom(...NAMES), isReachable: boolean(), id: constantFrom(..."abcdefgh") }),
  { selector: ({ id }) => id, maxLength: 8 },
).map((entries) => entries.map(({ id, name, isReachable }) => device(id, name, isReachable)));

test("rule: on a phone, Send to lists every other device, the reachable ones first", () => {
  assertProperty(
    property(anyDevices, constantFrom(..."abcdefgh"), (devices, own) => {
      const listed = withPhoneArrays(() => listSendTargets(devices, own));
      const others = devices.filter(({ deviceId }) => deviceId !== own);
      expect(new Set(listed)).toEqual(new Set(others));
      expect(listed).toHaveLength(others.length);
      const reachable = listed.map((entry) => entry.reachable);
      expect(reachable.lastIndexOf(true)).toBeLessThan(
        reachable.includes(false) ? reachable.indexOf(false) : listed.length,
      );
    }),
  );
});

describe("listSendTargets", () => {
  it("leaves out the device that holds the menu and lists reachable devices first", () => {
    const devices = [
      device("web", "Web browser", false),
      device("me", "Mac app", true),
      device("pixel", "Pixel", true),
      device("ipad", "iPad", true),
    ];
    expect(listSendTargets(devices, "me").map((d) => d.name)).toEqual([
      "iPad",
      "Pixel",
      "Web browser",
    ]);
  });
});

describe("fileNameOf", () => {
  it("takes the last path segment on either separator", () => {
    expect(fileNameOf("/home/k/out/clip.mp4")).toBe("clip.mp4");
    expect(fileNameOf("C:\\out\\clip.mp4")).toBe("clip.mp4");
  });
});

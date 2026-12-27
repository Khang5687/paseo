import { act } from "react";
import { Linking, View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { SidebarCalloutProvider } from "@/contexts/sidebar-callout-context";
import { DEFAULT_SIDEBAR_WIDTH } from "@/stores/panel-store";
import { find, mountInApp, press, unmountFromApp } from "@/test/mount-in-app";
import { ForkUpdateAboutRows } from "./about-rows";
import { ForkUpdateHost } from "./fork-update-host";
import { BARISTORE_PASEO_LINK, IOS_BUNDLE_ID, IOS_SOURCE_URL } from "./ios-update";
import { formatForkBuildLabel } from "./model";
import { ForkUpdateSidebarSlot } from "./sidebar-slot";
import { useForkUpdatesStore } from "./store";

const OWN = { id: "2026-12-26T053611Z", sha: "own", builtAt: "2026-12-26T05:36:11Z" };
const NEWER = "2026-12-26T054856Z";
const NEWER_LABEL = formatForkBuildLabel("2026-12-26T05:48:56Z");

vi.mock("./own-build", () => ({
  readOwnForkBuild: async () => ({ platform: "ios", build: OWN }),
}));

function published(id: string) {
  const version = {
    downloadURL: `https://github.com/Khang5687/paseo/releases/download/ios-updates/Paseo-ios-${id}.ipa`,
    localizedDescription: "- #608 fix(app): a message still goes out after Home on a dead link",
  };
  return {
    apps: [{ bundleIdentifier: IOS_BUNDLE_ID, versions: [version] }],
    paseoFork: { build: id, sha: id === OWN.id ? OWN.sha : "newer" },
  };
}

/** What GitHub has; only the source's own address answers. */
let onGithub = NEWER;
const openURL = vi.spyOn(Linking, "openURL");
const realFetch = window.fetch.bind(window);

beforeEach(async () => {
  onGithub = NEWER;
  openURL.mockReset().mockResolvedValue(undefined);
  await AsyncStorage.removeItem("fork-updates:last-build");
  useForkUpdatesStore.setState({
    own: null,
    source: null,
    iosNews: { release: null, hostBuilds: [] },
    whatsNewOpen: false,
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    input === IOS_SOURCE_URL ? Response.json(published(onGithub)) : realFetch(input, init),
  );
});

afterEach(() => {
  unmountFromApp();
  vi.unstubAllGlobals();
});

const sidebarStyle = { width: DEFAULT_SIDEBAR_WIDTH };
const phoneStyle = { width: "100%" } as const;

/** The card where the chat list has it: across a phone, in the sidebar's width on an iPad. */
async function openApp(width = 390, height = 844) {
  await page.viewport(width, height);
  await mountInApp(
    <SidebarCalloutProvider>
      <ForkUpdateHost />
      <View style={width < 500 ? phoneStyle : sidebarStyle}>
        <ForkUpdateSidebarSlot />
      </View>
    </SidebarCalloutProvider>,
  );
}

const words = (testID: string) => find(testID)?.textContent ?? "";

it.each([
  [390, 844],
  [820, 1180],
  [1180, 820],
])("shows the update with both keys whole at %ix%i, with no host", async (width, height) => {
  await openApp(width, height);
  await expect.poll(() => find("fork-update-callout")).not.toBeNull();

  expect(words("fork-update-callout")).toContain("Update available");
  expect(words("fork-update-callout")).toContain(`Build ${NEWER_LABEL}`);
  // Without a host nobody knows how many builds he skipped.
  expect(words("fork-update-callout")).not.toMatch(/\d+ changes?/);
  const card = find("fork-update-callout")!.getBoundingClientRect();
  const keys = ["fork-update-whats-new", "fork-update-open-baristore"].map((id) => find(id)!);
  for (const key of keys) {
    const box = key.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(card.left);
    expect(box.right).toBeLessThanOrEqual(Math.min(card.right, width));
    expect(box.bottom).toBeLessThanOrEqual(height);
    const label = key.firstElementChild!;
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  }
  expect(keys[0].getBoundingClientRect().right).toBeLessThan(keys[1].getBoundingClientRect().left);
});

it("opens Paseo's page in BariStore, and says so when BariStore is not there", async () => {
  await openApp();
  await expect.poll(() => find("fork-update-open-baristore")).not.toBeNull();
  await press("fork-update-open-baristore");
  expect(openURL.mock.calls).toEqual([[BARISTORE_PASEO_LINK]]);
  expect(document.body.textContent).not.toContain("BariStore is not on this device");

  openURL.mockRejectedValue(new Error("Unable to open URL"));
  await press("fork-update-open-baristore");
  await expect.poll(() => document.body.textContent).toContain("BariStore is not on this device");
  expect(find("fork-update-callout")).not.toBeNull();
});

it("shows the new build's changes in What's new", async () => {
  await openApp(820, 1180);
  await expect.poll(() => find("fork-update-whats-new")).not.toBeNull();
  await press("fork-update-whats-new");
  await expect
    .poll(() => words(`fork-whats-new-${NEWER}`))
    .toContain("#608 fix(app): a message still goes out after Home on a dead link");
});

it("finds an update that came out while the app was in the background", async () => {
  onGithub = OWN.id;
  await openApp();
  await expect
    .poll(() => useForkUpdatesStore.getState().source?.status.updateAvailable)
    .toBe(false);
  expect(find("fork-update-callout")).toBeNull();

  onGithub = NEWER;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => find("fork-update-callout")).not.toBeNull();
});

it("says once, with the date, that this build is the new one", async () => {
  onGithub = OWN.id;
  const note = `Updated to build ${formatForkBuildLabel(OWN.builtAt)}`;
  await AsyncStorage.setItem("fork-updates:last-build", "older");
  await openApp();
  await expect.poll(() => document.body.textContent).toContain(note);

  await openApp();
  await expect.poll(() => useForkUpdatesStore.getState().source).not.toBeNull();
  expect(document.body.textContent).not.toContain(note);
});

it("has the same update in Settings › About, without the download switch", async () => {
  await page.viewport(390, 844);
  useForkUpdatesStore.setState({ own: { platform: "ios", build: OWN } });
  await mountInApp(<ForkUpdateAboutRows />);
  await expect.poll(() => find("fork-about-open-baristore")).not.toBeNull();
  expect(words("fork-about-this-device")).toContain(formatForkBuildLabel(OWN.builtAt));
  expect(words("fork-about-newest")).toContain(NEWER_LABEL);
  expect(words("fork-about-newest")).toContain("Newer than yours");
  expect(words("fork-about-update")).toContain("Tap Update in BariStore");
  expect(find("fork-about-whats-new")).not.toBeNull();
  expect(find("fork-about-auto-download")).toBeNull();

  await press("fork-about-open-baristore");
  expect(openURL.mock.calls).toEqual([[BARISTORE_PASEO_LINK]]);
});

import { describe, expect, it } from "vitest";
import { parseSceneRuntimeMessage, sceneInjection } from "./messages";

describe("parseSceneRuntimeMessage", () => {
  it("takes a tap on a person or a shop", () => {
    const tap = { type: "tap", target: "chat", id: "host:workspace" };
    expect(parseSceneRuntimeMessage(tap)).toEqual(tap);
  });

  it("takes the Escape pressed inside the page", () => {
    expect(parseSceneRuntimeMessage({ type: "escape" })).toEqual({ type: "escape" });
  });

  it.each([
    null,
    "tap",
    { type: "tap", target: "delete", id: "host:workspace" },
    { type: "tap", target: "chat", id: "" },
    { type: "tap", target: "chat", id: "x".repeat(501) },
    { type: "tap", target: "chat" },
    { type: "failed", reason: "anything" },
    { type: "stats", fps: -1, hz: null, quality: "low" },
    { type: "openUrl", url: "https://example.com" },
  ])("ignores %j", (message) => {
    expect(parseSceneRuntimeMessage(message)).toBeNull();
  });
});

describe("sceneInjection", () => {
  it("cannot end the page's script, whatever a project is called", () => {
    const script = sceneInjection({
      type: "street",
      street: { shops: [], gone: ["</script><script>x()</script>"], weather: "dry", drones: 0 },
    });
    expect(script).not.toContain("</script");
  });
});

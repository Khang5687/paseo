import { describe, expect, it } from "vitest";
import { buildHostNameHints } from "./host-name-hints";

describe("buildHostNameHints", () => {
  it("gives two hosts with the same name their server ids, and leaves a unique name alone", () => {
    const hints = buildHostNameHints([
      { serverId: "srv_a", label: "omen" },
      { serverId: "srv_b", label: "Omen " },
      { serverId: "srv_c", label: "mac" },
    ]);

    expect(hints.get("srv_a")).toBe("srv_a");
    expect(hints.get("srv_b")).toBe("srv_b");
    expect(hints.has("srv_c")).toBe(false);
  });
});

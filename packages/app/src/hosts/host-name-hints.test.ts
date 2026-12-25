import {
  array,
  assert as assertProperty,
  constantFrom,
  property,
  record,
  uniqueArray,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import { buildHostNameHints } from "./host-name-hints";

const letter = constantFrom("a", "b", "c", "7");
const anyHosts = uniqueArray(
  record({
    serverId: array(letter, { minLength: 1, maxLength: 4 }).map((id) => `srv_${id.join("")}`),
    label: constantFrom("omen", "Omen ", "OMEN", "mac", "localhost", ""),
  }),
  { selector: ({ serverId }) => serverId, maxLength: 6 },
);

test("rule: no two computers look the same, and a name of its own stays as it is", () => {
  assertProperty(
    property(anyHosts, (hosts) => {
      const hints = buildHostNameHints(hosts);
      const names = hosts.map(({ label }) => label.trim().toLowerCase());
      const shown = hosts.map(({ serverId }, index) => `${names[index]} ${hints.get(serverId)}`);
      expect(new Set(shown).size).toBe(hosts.length);
      hosts.forEach(({ serverId }, index) => {
        const name = names[index]!;
        expect(hints.has(serverId)).toBe(names.indexOf(name) !== names.lastIndexOf(name));
      });
    }),
  );
});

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

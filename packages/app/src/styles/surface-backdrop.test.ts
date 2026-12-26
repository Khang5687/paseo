import { expect, it, vi } from "vitest";
import { knockoutRing } from "./surface-backdrop";

vi.mock("@/constants/platform", () => ({ isWeb: false }));

// Art often loads after the first frame, and Unistyles lays the new native style over the old one
// without clearing what the new one leaves out.
it("leaves nothing of a native ring behind when the surface turns see-through", () => {
  const ring = { size: 12, width: 2 };
  const solid = knockoutRing("#101010", ring);
  const seeThrough = knockoutRing("transparent", ring);
  expect({ ...solid, ...seeThrough }).toEqual(seeThrough);
  expect({ ...seeThrough, ...solid }).toEqual(solid);
});

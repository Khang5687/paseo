import { expect, it, vi } from "vitest";
import { createDeferred } from "./deferred";

vi.mock("./deferred", () => ({ createDeferred: vi.fn() }));

// Our patch of @vitest/browser-playwright keeps one route for the whole run. Without it, a file
// that ends can stop request interception under the next file's first import, and the run dies
// with "Route is already handled!" (vitest-dev/vitest#11083).
it("keeps request interception on for as long as a mock is registered", async () => {
  expect(vi.isMockFunction(createDeferred)).toBe(true);
  const response = await fetch("/__vitest_interception_probe__", { cache: "no-store" });
  expect(response.headers.get("x-vitest-probe")).toBe("1");
});

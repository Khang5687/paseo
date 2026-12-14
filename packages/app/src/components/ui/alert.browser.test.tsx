import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Alert, type AlertProps } from "./alert";

const mounted: { root: Root; container: HTMLDivElement }[] = [];

function mountAlert(props: AlertProps): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<Alert testID="alert-under-test" {...props} />));
  mounted.push({ root, container });
  const box = container.querySelector('[data-testid="alert-under-test"]');
  if (!(box instanceof HTMLElement)) throw new Error("Alert did not render its box");
  return box;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

describe("Alert", () => {
  it("announces an error as an alert", () => {
    const box = mountAlert({ variant: "error", description: "Could not send" });

    expect(box.getAttribute("role")).toBe("alert");
  });

  it("reads a status line politely instead of as an alert", () => {
    const box = mountAlert({
      variant: "info",
      description: "Sending 2 of 4 photos…",
      role: "status",
    });

    expect(box.getAttribute("role")).toBe("status");
    expect(box.getAttribute("aria-live")).toBe("polite");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

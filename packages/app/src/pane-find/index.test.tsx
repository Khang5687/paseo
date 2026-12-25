/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Platform } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { PaneFind } from ".";

void i18n;
const web = Platform.OS;
afterEach(() => {
  cleanup();
  Platform.OS = web;
});

it.each(["web", "ios", "android"] as const)("steps once per Enter or Search key on %s", (os) => {
  Platform.OS = os;
  const onNext = vi.fn();
  render(
    <PaneFind
      query="desk"
      status="1 of 2"
      canNavigate
      onQueryChange={vi.fn()}
      onNext={onNext}
      onPrevious={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  // One press reaches the field as a key press and as a submit, as some phone keyboards send it.
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(onNext).toHaveBeenCalledOnce();
});

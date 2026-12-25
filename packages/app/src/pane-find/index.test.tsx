/**
 * @vitest-environment jsdom
 */
import { cleanup, render } from "@testing-library/react";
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

// React Native Web turns an Enter it is not kept from into a submit, so the two are apart here.
const field = vi.hoisted(() => ({
  onKeyPress: null as ((event: unknown) => void) | null,
  onSubmitEditing: undefined as (() => void) | undefined,
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: (props: typeof field) => {
    field.onKeyPress = props.onKeyPress;
    field.onSubmitEditing = props.onSubmitEditing;
    return null;
  },
}));

const keyPress = () =>
  field.onKeyPress?.({ nativeEvent: { key: "Enter" }, preventDefault() {}, stopPropagation() {} });
const submit = () => field.onSubmitEditing?.();
it.each([
  ["a web Enter", "web", [keyPress]],
  ["the Search key", "ios", [submit]],
  ["the Search key", "android", [submit]],
  ["a Search key that sends an Enter too", "android", [keyPress, submit]],
] as const)("steps once for %s on %s", (_, os, events) => {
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
  for (const send of events) send();
  expect(onNext).toHaveBeenCalledOnce();
});

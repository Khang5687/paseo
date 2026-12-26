import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { createDraftStoreLocal } from "@/composer/draft/use-agent-draft-sync";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { MessagePayload } from "@/composer/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ToastProvider } from "@/contexts/toast-context";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useDraftStore } from "@/stores/draft-store";
import { MessageInput } from "./input";

const DRAFT_KEY = "draft:remote";
const EMPTY_ATTACHMENTS: [] = [];
const EMPTY_MENU_ITEMS: [] = [];

const sent: string[] = [];
const submit = (payload: MessagePayload) => void sent.push(payload.text);
let showRemoteText: (text: string) => void = () => {};

function Composer() {
  const draft = useAgentInputDraft({ draftKey: DRAFT_KEY });
  showRemoteText = draft.showRemoteText;
  const { subscribe, getSnapshot } = draft.textSource;
  const text = React.useSyncExternalStore(subscribe, getSnapshot);
  return (
    <MessageInput
      value={text}
      onChangeText={draft.editText}
      onSubmit={submit}
      attachments={EMPTY_ATTACHMENTS}
      cwd="/workspace"
      attachmentMenuItems={EMPTY_MENU_ITEMS}
      client={null}
      defaultSendBehavior="interrupt"
      alternateSendBehavior="queue"
      sendShortcut="enter"
      textReplacement={draft.textReplacement}
    />
  );
}

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  useDraftStore.getState().clearDraftInput({ draftKey: DRAFT_KEY, lifecycle: "abandoned" });
});

/** Types over all the box holds, with no time for React to draw before it. */
function typeAtOnce(text: string): void {
  document.execCommand("selectAll");
  document.execCommand("insertText", false, text);
}

it("sends what he typed right as another device's draft arrived", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CoreRegistriesProvider>
        <ViewportProvider>
          <ToastProvider>
            <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
              <Composer />
            </ComposerKeyboardScopeProvider>
          </ToastProvider>
        </ViewportProvider>
      </CoreRegistriesProvider>
    </QueryClientProvider>,
  );
  const box = page.getByRole("textbox", { name: "Message agent..." });
  const local = createDraftStoreLocal(DRAFT_KEY, showRemoteText);
  local.apply({ text: "Sent from the tab.", attachments: [] }, Date.now());
  await expect.element(box).toHaveTextContent("Sent from the tab.");
  await box.click();

  // The other device sent it, so its draft is empty now.
  local.apply({ text: "", attachments: [] }, Date.now());
  typeAtOnce("Sent from here.");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => sent).toEqual(["Sent from here."]);
});

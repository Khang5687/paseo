import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { MessagePayload } from "@/composer/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ToastProvider } from "@/contexts/toast-context";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useDraftStore } from "@/stores/draft-store";
import { MessageInput } from "./input";

const DRAFT_KEY = "draft:remote";
const EMPTY_ATTACHMENTS: [] = [];
const getEmptyMenuItems = (): [] => [];
const DICTATION_TARGET = { key: DRAFT_KEY, sendsTo: DRAFT_KEY, open: null };

const sent: string[] = [];
const submit = (payload: MessagePayload) => void sent.push(payload.text);

function Composer() {
  const draft = useAgentInputDraft({ draftKey: DRAFT_KEY });
  const { subscribe, getSnapshot } = draft.textSource;
  const text = React.useSyncExternalStore(subscribe, getSnapshot);
  return (
    <MessageInput
      value={text}
      onChangeText={draft.editText}
      onSubmit={submit}
      attachments={EMPTY_ATTACHMENTS}
      cwd="/workspace"
      getAttachmentMenuItems={getEmptyMenuItems}
      dictationTarget={DICTATION_TARGET}
      muteAudioWhileDictating={false}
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

/** Another window of this browser saves the draft; the browser then tells this one. */
function saveInOtherWindow(text: string, version: number): void {
  const record = {
    input: { text, attachments: [] },
    lifecycle: text ? "active" : "sent",
    updatedAt: Date.now() + version,
    version,
  };
  const state = { drafts: { [DRAFT_KEY]: record }, createModalDraft: null };
  const newValue = JSON.stringify({ version: 5, state });
  window.dispatchEvent(new StorageEvent("storage", { key: "paseo-drafts", newValue }));
}

/** The first key that can come after the browser told this window: its own task's work is done. */
async function typeNext(text: string): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  document.execCommand("selectAll");
  document.execCommand("insertText", false, text);
}

it("sends what he typed right after another window sent the shared draft", async () => {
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
  saveInOtherWindow("Sent from the other window.", 10);
  await expect.element(box).toHaveTextContent("Sent from the other window.");
  await box.click();

  saveInOtherWindow("", 11);
  await typeNext("Sent from here.");
  await userEvent.keyboard("{Enter}");

  await expect.poll(() => sent).toEqual(["Sent from here."]);
});

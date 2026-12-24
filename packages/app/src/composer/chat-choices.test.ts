// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { useChatChoices } from "./chat-choices";

const PHOTO: AttachmentMetadata = {
  id: "photo-1",
  mimeType: "image/png",
  storageType: "native-file",
  storageKey: "file:///photo-1.png",
  createdAt: 0,
};

function openChat(targetKey: string) {
  return renderHook((key: string) => useChatChoices(key), { initialProps: targetKey });
}

describe("composer choices when one composer switches chats", () => {
  afterEach(cleanup);

  it("closes the photo editor, and a late setter from the old chat opens nothing in the new one", () => {
    const hook = openChat("chat-a");
    act(() => hook.result.current.setEditingPhoto(PHOTO));
    const setInChatA = hook.result.current.setEditingPhoto;
    expect(hook.result.current.editingPhoto).toBe(PHOTO);

    hook.rerender("chat-b");
    expect(hook.result.current.editingPhoto).toBeNull();
    act(() => setInChatA(PHOTO));
    expect(hook.result.current.editingPhoto).toBeNull();
  });

  it("keeps Send original size with the chat it was turned on in", () => {
    const hook = openChat("chat-a");
    act(() => hook.result.current.setSendOriginalImages(true));
    const setInChatA = hook.result.current.setSendOriginalImages;

    hook.rerender("chat-b");
    expect(hook.result.current.sendOriginalImages).toBe(false);
    hook.rerender("chat-a");
    expect(hook.result.current.sendOriginalImages).toBe(true);

    // A send that finishes after the switch turns off its own chat's choice only.
    hook.rerender("chat-b");
    act(() => hook.result.current.setSendOriginalImages(true));
    act(() => setInChatA(false));
    expect(hook.result.current.sendOriginalImages).toBe(true);
    hook.rerender("chat-a");
    expect(hook.result.current.sendOriginalImages).toBe(false);
  });

  it("keeps a queued message under edit with its own chat", () => {
    const hook = openChat("chat-a");
    act(() => hook.result.current.setIsEditingQueuedMessage(true));

    hook.rerender("chat-b");
    expect(hook.result.current.isEditingQueuedMessage).toBe(false);
    hook.rerender("chat-a");
    expect(hook.result.current.isEditingQueuedMessage).toBe(true);
  });

  it("still knows a queued message is under edit after a new layout mounts the composer again", () => {
    const phone = openChat("chat-resized");
    act(() => phone.result.current.setIsEditingQueuedMessage(true));
    phone.unmount();

    const desktop = openChat("chat-resized");
    expect(desktop.result.current.isEditingQueuedMessage).toBe(true);
    act(() => desktop.result.current.setIsEditingQueuedMessage(false));
    desktop.unmount();
    expect(openChat("chat-resized").result.current.isEditingQueuedMessage).toBe(false);
  });
});

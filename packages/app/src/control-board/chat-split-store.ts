import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { BOARD_CHAT_LAYOUT, clampChatShare } from "./chat-side";

const ChatSplitSchema = z.strictObject({ tallChatShare: z.number() });

/** How the owner split chat and question on an upright tablet; kept on this device. */
export const useChatSplitStore = create<z.infer<typeof ChatSplitSchema>>()(
  persist(() => ({ tallChatShare: BOARD_CHAT_LAYOUT.tallChatShare as number }), {
    name: "control-board-chat-split",
    version: 1,
    storage: createValidatedPersistStorage(AsyncStorage, ChatSplitSchema),
  }),
);

export function saveTallChatShare(share: number): void {
  useChatSplitStore.setState({ tallChatShare: clampChatShare(share) });
}

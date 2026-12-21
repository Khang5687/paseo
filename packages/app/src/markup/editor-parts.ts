import { useEffect, useMemo, useRef, useState } from "react";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { deleteAttachments } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { carryPinNumber } from "@/composer/photo-editor/pin-numbers";
import type { PhotoEditorDictation, PhotoEditResult } from "@/composer/photo-editor/types";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import {
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { rememberMarkedPhoto } from "./store";

// What the chat's Mark up (host.tsx) and the board pad (pad.tsx) share around the photo editor.

/**
 * The photo the editor opens: `load` puts it in the attachment store, at least `delayMs` after
 * `key` is set. Null while it loads, and while `key` is null. The file is deleted when the key
 * changes or the editor goes: Done writes a new file of its own.
 */
export function useEditorPhoto(input: {
  key: string | null;
  load: () => Promise<AttachmentMetadata>;
  delayMs: number;
  onFailed: () => void;
}): AttachmentMetadata | null {
  const { key, delayMs, onFailed } = input;
  const loadRef = useRef(input.load);
  loadRef.current = input.load;
  const [photo, setPhoto] = useState<AttachmentMetadata | null>(null);
  useEffect(() => {
    setPhoto(null);
    if (key === null) return;
    let disposed = false;
    let copy: AttachmentMetadata | null = null;
    let release: (() => void) | null = null;
    void (async () => {
      try {
        // Executor form: Hermes has no Promise.withResolvers.
        const wait = new Promise((resolve) => setTimeout(resolve, delayMs));
        const [loaded] = await Promise.all([loadRef.current(), wait]);
        copy = loaded;
        if (disposed) {
          void deleteAttachments([loaded]);
          return;
        }
        // The copy is in no draft yet; keep the attachment clean-up away from it while open.
        release = retainAttachmentForGarbageCollection(loaded.id);
        setPhoto(loaded);
      } catch (error) {
        console.warn("[markup] Could not open the picture", error);
        if (!disposed) onFailed();
      }
    })();
    return () => {
      disposed = true;
      release?.();
      if (copy) void deleteAttachments([copy]);
    };
  }, [delayMs, key, onFailed]);
  return photo;
}

/** The chat's voice typing, for talk-while-you-point on a picture marked for `agentId`. */
export function useEditorDictation(serverId: string, agentId: string): PhotoEditorDictation {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(serverId);
  const ready = useIsDictationReady({ serverId, isConnected, agentDirectoryStatus });
  return useMemo(() => ({ client, agentId, ready }), [agentId, client, ready]);
}

/** Keeps what an edit numbered, for a later edit of the same photo and for the checklist. */
export function keepEdit(result: PhotoEditResult): void {
  carryPinNumber({ to: result.photo.id, next: result.nextNumber });
  rememberMarkedPhoto({ photo: result.photo, numbered: result.numbered, marked: result.marked });
}

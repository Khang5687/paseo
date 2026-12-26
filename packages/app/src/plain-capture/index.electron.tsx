import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActionHandler } from "@/actions";
import { useToast } from "@/contexts/toast-context";
import { getDesktopWindow } from "@/desktop/electron/window";
import {
  type DesktopCleanShotOpenResult,
  getDesktopHost,
  isElectronRuntimeMac,
} from "@/desktop/host";
import { setSkinArtHidden } from "@/skins";
import { PLAIN_CAPTURE_ACTION_ID } from "./action-id";
import { createPlainCaptureController, type PlainCaptureFailure } from "./controller";

export { PLAIN_CAPTURE_ACTION_ID } from "./action-id";

export function isPlainCaptureSupported(): boolean {
  return isElectronRuntimeMac() && typeof getDesktopHost()?.capture?.openCleanShot === "function";
}

/** Two animation frames: the first runs before the hidden art is painted, the second after. */
function waitForPaint(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  return promise;
}

function readFocused(event: unknown): boolean | null {
  if (!event || typeof event !== "object" || !("focused" in event)) return null;
  return typeof event.focused === "boolean" ? event.focused : null;
}

function subscribeWindowFocus(listener: (focused: boolean) => void): () => void {
  const subscribe = getDesktopWindow()?.onFocusChanged;
  if (typeof subscribe !== "function") return () => {};
  return subscribe((event) => {
    const focused = readFocused(event);
    if (focused !== null) listener(focused);
  });
}

function openCleanShot(): Promise<DesktopCleanShotOpenResult> {
  const open = getDesktopHost()?.capture?.openCleanShot;
  if (typeof open !== "function") return Promise.resolve({ status: "not-found" });
  return open();
}

/** Runs the plain-background screenshot shortcut and its Command Center row. */
export function PlainCaptureHost(): null {
  const { t } = useTranslation();
  const toast = useToast();
  const notifyRef = useRef<(failure: PlainCaptureFailure) => void>(() => {});
  notifyRef.current = (failure) => {
    toast.error(
      t(
        failure === "not-found"
          ? "shell.plainCapture.cleanShotNotFound"
          : "shell.plainCapture.cleanShotFailed",
      ),
    );
  };
  const [supported] = useState(isPlainCaptureSupported);
  const [controller] = useState(() =>
    createPlainCaptureController({
      setArtHidden: setSkinArtHidden,
      waitForPaint,
      openCleanShot,
      subscribeWindowFocus,
      onFailure: (failure) => notifyRef.current(failure),
    }),
  );

  useEffect(() => () => controller.dispose(), [controller]);

  useActionHandler(
    PLAIN_CAPTURE_ACTION_ID,
    () => {
      void controller.toggle();
    },
    { enabled: supported },
  );
  return null;
}

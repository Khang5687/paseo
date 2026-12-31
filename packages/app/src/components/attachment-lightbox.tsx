import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { PictureSurface, usePictureStage } from "@/components/picture-stage";
import {
  type ComponentType,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import type { AttachmentMetadata } from "@/attachments/types";
import { useAttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Button } from "@/components/ui/button";
import { FLOATING_RAIL } from "@/components/ui/floating-control";
import { Icon } from "@/components/ui/icon";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ToolbarChrome, ToolbarPill } from "@/components/ui/toolbar-chrome";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { SPACING } from "@/styles/theme";
import { WindowChromeRootRegion } from "@/utils/desktop-window";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import type { ViewportSize } from "@/components/zoomable-viewport/geometry";
import { useGlobalOverlayLayer } from "@/lib/overlay-root";
import { WindowSafeArea } from "@/window-layout";

export type ImageLightboxSource =
  | { type: "attachment"; metadata: AttachmentMetadata }
  | { type: "uri"; uri: string; contentSize?: ViewportSize };

/** A labelled button under the picture, for a thing to do with it (Compare, Mark up). */
export interface LightboxBottomAction {
  label: string;
  icon: ComponentType<{ color: string; size: number }>;
  variant: "default" | "secondary";
  onPress: () => void;
  /** Holds the button's place until it can be used. */
  disabled?: boolean;
  testID?: string;
}

interface AttachmentLightboxProps {
  source: ImageLightboxSource | null;
  onClose: () => void;
  bottomActions?: LightboxBottomAction[];
  /** Fills the view in place of the picture and brings its own way to close. */
  cover?: ReactElement | null;
}

function LightboxTopRow({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <View pointerEvents="box-none" style={styles.topRow} testID="attachment-lightbox-top-row">
      <ToolbarChrome bareChromeScope="header-island">
        <ToolbarPill testID="attachment-lightbox-close-pill">
          <LightboxCloseButton label={label} onClose={onClose} />
        </ToolbarPill>
      </ToolbarChrome>
    </View>
  );
}

const NO_ACTIONS: LightboxBottomAction[] = [];
const LIGHTBOX_FIT = { padding: SPACING[4], maxWidth: 960, maxHeight: 640 };

function LightboxCloseButton({ label, onClose }: { label: string; onClose: () => void }) {
  return (
    <ToolbarButton size="large" label={label} onPress={onClose} testID="attachment-lightbox-close">
      <Icon name="close" bareTone="onDarkBackdrop" />
    </ToolbarButton>
  );
}

export function AttachmentLightbox({
  source,
  onClose,
  bottomActions = NO_ACTIONS,
  cover = null,
}: AttachmentLightboxProps) {
  const metadata = source?.type === "attachment" ? source.metadata : null;
  const attachmentPreview = useAttachmentPreviewUrl(metadata);
  const previewUrl = attachmentPreview.status === "ready" ? attachmentPreview.url : null;
  const url = source?.type === "uri" ? source.uri : previewUrl;
  const panelActive = useRetainedPanelActive();
  const open = source !== null && panelActive;
  const modalLayer = useGlobalOverlayLayer("modal", open);
  const staged = usePictureStage() !== null;

  // The image belongs to the panel that opened it and closes for good when that panel leaves the
  // screen. On web the Modal portals out of the hidden panel, and the hidden chat is frozen on the
  // next commit, so the lightbox must also unmount in this inactive commit (see MenuSurface).
  useEffect(() => {
    if (source !== null && !panelActive) onClose();
  }, [onClose, panelActive, source]);

  const handleOverlayKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return true;
    },
    [onClose],
  );
  const overlayHandle = useOverlayRegistration({
    keys: ["Escape"],
    active: open,
    layer: modalLayer,
    // On a stage the picture covers only its region: typing beside it goes on.
    manageFocus: !staged,
    onKeyDown: handleOverlayKeyDown,
  });

  if (!open) {
    return null;
  }

  const content = (
    <View ref={overlayHandle.ref} tabIndex={isWeb ? -1 : undefined} style={styles.root}>
      {cover ? (
        <LightboxInsets style={styles.cover}>{cover}</LightboxInsets>
      ) : (
        <LightboxPicture
          key={url}
          url={url}
          missing={url === null && attachmentPreview.status === "failed"}
          contentSize={source.type === "uri" ? source.contentSize : undefined}
          bottomActions={bottomActions}
          onClose={onClose}
        />
      )}
    </View>
  );
  return (
    <PictureSurface onClose={onClose}>
      {staged ? (
        content
      ) : (
        <View style={styles.root}>
          {/* The modal draws over the whole window: its insets are the window's, not the ones left
              where the image was opened (inside a sheet tab, the bottom one is already spent). */}
          <WindowSafeArea>
            <WindowChromeRootRegion corners="both">{content}</WindowChromeRootRegion>
          </WindowSafeArea>
        </View>
      )}
    </PictureSurface>
  );
}

/** The picture with its close button and what can be done with it. Keyed by picture: an error is its own. */
function LightboxPicture({
  url,
  missing,
  contentSize,
  bottomActions,
  onClose,
}: {
  url: string | null;
  /** The picture's file is gone. */
  missing: boolean;
  contentSize: ViewportSize | undefined;
  bottomActions: LightboxBottomAction[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const [errored, setErrored] = useState(false);
  const failed = errored || missing;
  const handleImageError = useCallback(() => setErrored(true), []);
  return (
    <>
      <Pressable
        testID="attachment-lightbox-backdrop"
        tabIndex={isWeb ? -1 : undefined}
        accessibilityRole="button"
        accessibilityLabel={t("message.attachments.dismissImage")}
        onPress={onClose}
        style={styles.backdrop}
      />
      <LightboxImageArea
        closeLabel={t("message.attachments.closeImage")}
        onClose={onClose}
        bottomActions={!failed && url ? bottomActions : NO_ACTIONS}
      >
        {failed ? (
          <Text style={styles.errorText}>{t("message.attachments.imageLoadFailed")}</Text>
        ) : null}
        {!failed && url ? (
          <ZoomableImage
            accessibilityLabel={t("composer.attachments.openImage")}
            contentSize={contentSize}
            // On a phone fingers zoom, and the buttons would lie over the picture.
            controls={compact ? "none" : "always"}
            fit={LIGHTBOX_FIT}
            onError={handleImageError}
            onPressOutsideContent={onClose}
            style={styles.imageViewport}
            testID="attachment-lightbox"
            uri={url}
          />
        ) : null}
      </LightboxImageArea>
    </>
  );
}

/** Fills the surface and keeps its content off the notch and the system bars. */
function LightboxInsets({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const insets = useSafeAreaInsets();
  const padded = useMemo(
    () => [
      styles.contentLayer,
      style,
      {
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      },
    ],
    [insets.bottom, insets.left, insets.right, insets.top, style],
  );
  return (
    <View pointerEvents="box-none" style={padded}>
      {children}
    </View>
  );
}

function LightboxImageArea({
  closeLabel,
  onClose,
  children,
  bottomActions,
}: {
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
  bottomActions: LightboxBottomAction[];
}) {
  return (
    <LightboxInsets>
      <LightboxTopRow label={closeLabel} onClose={onClose} />
      <View pointerEvents="box-none" style={styles.imageArea}>
        {children}
      </View>
      {bottomActions.length > 0 ? (
        <View pointerEvents="box-none" style={styles.footer}>
          {bottomActions.map((action) => (
            <Button
              key={action.label}
              variant={action.variant}
              leftIcon={action.icon}
              onPress={action.onPress}
              disabled={action.disabled}
              testID={action.testID}
            >
              {action.label}
            </Button>
          ))}
        </View>
      ) : null}
    </LightboxInsets>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  backdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.9)",
  },
  contentLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  // Solid, and a little lighter than black: the chat must not show through, and a dark
  // screenshot keeps an edge.
  cover: { backgroundColor: "#1a1a1a" },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: FLOATING_RAIL,
    paddingTop: theme.spacing[2],
    flexShrink: 0,
  },
  imageArea: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    flexDirection: "row",
    justifyContent: "center",
    gap: SPACING[3],
    paddingVertical: SPACING[3],
  },
  imageViewport: {
    flex: 1,
    width: "100%",
    alignSelf: "center",
  },
  errorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));

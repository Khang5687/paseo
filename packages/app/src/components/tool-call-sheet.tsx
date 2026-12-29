import React, { createContext, useContext, useCallback, useMemo } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { BottomSheetScrollView } from "@gorhom/bottom-sheet";
import {
  IsolatedBottomSheetModal,
  type ContextBridge,
  useIsolatedBottomSheetVisibility,
} from "@/components/ui/isolated-bottom-sheet-modal";
import {
  SheetBottomInset,
  SheetHeaderSubtitle,
  SheetHeaderView,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { commandEndLabel } from "@/code-run/command-end";
import { ICON_SIZE } from "@/styles/theme";
import { type CallDescription, type OpenCall, readOpenCall } from "@/tool-calls/open-call";
import { buildToolCallPresentation } from "@/tool-calls/presentation";
import { useTargetAgentTitle } from "@/tool-calls/use-target-agent-title";
import type { StreamItem } from "@/types/stream";
import { resolveToolCallIcon, type ToolCallIconComponent } from "@/utils/tool-call-icon";
import { ToolCallDetailsContent } from "./tool-call-details";

// ----- Types -----

interface ToolCallSheetContextValue {
  openToolCall: (call: OpenCall) => void;
  closeToolCall: () => void;
}

// ----- Context -----

const ToolCallSheetContext = createContext<ToolCallSheetContextValue | null>(null);

export function useToolCallSheet(): ToolCallSheetContextValue {
  const context = useContext(ToolCallSheetContext);
  if (!context) {
    throw new Error("useToolCallSheet must be used within a ToolCallSheetProvider");
  }
  return context;
}

export function useToolCallSheetContextBridge(): ContextBridge {
  const context = useToolCallSheet();
  return useCallback(
    (children) => (
      <ToolCallSheetContext.Provider value={context}>{children}</ToolCallSheetContext.Provider>
    ),
    [context],
  );
}

interface ToolCallHeaderIconProps {
  icon: ToolCallIconComponent;
  size: number;
  color?: string;
}

function ToolCallHeaderIcon({ icon: Icon, size, color }: ToolCallHeaderIconProps) {
  return <Icon size={size} color={color} />;
}

const ThemedToolCallHeaderIcon = withUnistyles(ToolCallHeaderIcon, (theme) => ({
  color: theme.colors.foreground,
}));

export const ToolCallSheetModal = withUnistyles(IsolatedBottomSheetModal, (theme) => ({
  backgroundStyle: {
    backgroundColor: theme.colors.surface2,
    borderRadius: 16,
  },
  handleIndicatorStyle: {
    backgroundColor: theme.colors.palette.zinc[600],
  },
}));

// ----- Provider Component -----

interface ToolCallSheetProviderProps {
  /** The loaded timeline. An open sheet follows its call here. */
  tail?: readonly StreamItem[];
  head?: readonly StreamItem[];
  children: ReactNode;
}

const NO_ITEMS: readonly StreamItem[] = [];

export function ToolCallSheetProvider({
  tail = NO_ITEMS,
  head = NO_ITEMS,
  children,
}: ToolCallSheetProviderProps) {
  const [openCall, setOpenCall] = React.useState<OpenCall | null>(null);
  const [isSheetOpen, setIsSheetOpen] = React.useState(false);

  const snapPoints = useMemo(() => ["60%", "95%"], []);

  const openToolCall = useCallback((call: OpenCall) => {
    setOpenCall(call);
    setIsSheetOpen(true);
  }, []);

  const closeToolCall = useCallback(() => {
    setIsSheetOpen(false);
  }, []);

  const {
    sheetRef: bottomSheetRef,
    handleSheetChange,
    handleSheetDismiss,
  } = useIsolatedBottomSheetVisibility({
    visible: isSheetOpen,
    onClose: closeToolCall,
  });

  const handleToolCallSheetDismiss = useCallback(() => {
    handleSheetDismiss();
    setOpenCall(null);
  }, [handleSheetDismiss]);

  const contextValue = useMemo(
    () => ({ openToolCall, closeToolCall }),
    [openToolCall, closeToolCall],
  );

  return (
    <ToolCallSheetContext.Provider value={contextValue}>
      {children}
      <ToolCallSheetModal
        ref={bottomSheetRef}
        contextBridge={null}
        snapPoints={snapPoints}
        index={0}
        enableDynamicSizing={false}
        onChange={handleSheetChange}
        onDismiss={handleToolCallSheetDismiss}
        backdropOpacity={0.5}
        enablePanDownToClose
      >
        {openCall && (
          <ToolCallSheetContent
            call={readOpenCall(openCall, tail, head)}
            cwd={openCall.cwd}
            serverId={openCall.serverId}
            onClose={closeToolCall}
          />
        )}
      </ToolCallSheetModal>
    </ToolCallSheetContext.Provider>
  );
}

// ----- Sheet Content Component -----

interface ToolCallSheetContentProps {
  call: CallDescription;
  cwd: string | undefined;
  serverId: string | undefined;
  onClose: () => void;
}

const STATE_LABEL_KEYS = {
  executing: "toolCallGroup.state.running",
  running: "toolCallGroup.state.running",
  completed: "toolCallGroup.state.completed",
  failed: "toolCallGroup.state.failed",
  canceled: "toolCallGroup.state.canceled",
} as const satisfies Record<CallDescription["status"], string>;

function ToolCallSheetContent({ call, cwd, serverId, onClose }: ToolCallSheetContentProps) {
  const { t } = useTranslation();
  const { toolName, mcp, status, error, metadata } = call;
  const targetAgentTitle = useTargetAgentTitle({ serverId, toolName, mcp, detail: call.detail });
  const { displayName, detail, errorText, icon, isLoadingDetails } = buildToolCallPresentation({
    toolName,
    mcp,
    status,
    error: error ?? null,
    detail: call.detail,
    metadata,
    cwd,
    targetAgentTitle,
    resolveIcon: resolveToolCallIcon,
  });
  const end = detail?.type === "plain_text" ? detail.commandEnd : undefined;
  // The notice came through; the command it tells of may have failed.
  const state = end ? commandEndLabel(end, t) : t(STATE_LABEL_KEYS[status]);
  const header = useMemo<SheetHeader>(
    () => ({
      title: displayName,
      subtitle: <SheetHeaderSubtitle text={state} testID="tool-call-sheet-state" />,
      leading: <ThemedToolCallHeaderIcon icon={icon} size={ICON_SIZE.md} />,
    }),
    [displayName, icon, state],
  );

  return (
    <SheetBottomInset style={styles.container}>
      <SheetHeaderView header={header} onClose={onClose} closeTestID="tool-call-sheet-close" />

      {/* Content */}
      <BottomSheetScrollView style={styles.content} contentContainerStyle={styles.contentContainer}>
        <ToolCallDetailsContent
          toolName={toolName}
          mcp={mcp}
          detail={detail}
          errorText={errorText}
          fillAvailableHeight
          showLoadingSkeleton={isLoadingDetails}
        />
      </BottomSheetScrollView>
    </SheetBottomInset>
  );
}

// ----- Styles -----

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface2,
  },
  content: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surface2,
  },
  contentContainer: {
    padding: 0,
    flexGrow: 1,
  },
}));

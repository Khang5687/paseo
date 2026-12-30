import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

interface ComposerStatusLineValue {
  /** The track bar says whether it holds a pill, so an empty line takes no room. */
  reportPills: (hasPills: boolean) => void;
}

const ComposerStatusLineContext = createContext<ComposerStatusLineValue | null>(null);

/**
 * True while a card stands right above the composer's top line. What floats over the empty margin
 * under the last message would lie on the card then.
 */
export const ComposerCardsAboveContext = createContext(false);

/**
 * Whether this pill or track bar draws inside the phone's status line. Pills there drop their
 * border and fill and shrink to the line's height; the track bar stops floating over the
 * transcript.
 */
export function useComposerStatusLine(): ComposerStatusLineValue | null {
  return useContext(ComposerStatusLineContext);
}

/**
 * The phone's one thin line on the composer's top edge: the pane's tracks on the left ("Your
 * turn · 2 working", tasks, changes), the draft history on the right.
 *
 * On a wide layout that row floats over the transcript. On a phone with the keyboard up the
 * transcript clearance a floating row needs left about two lines of chat. Here the row is part of
 * the composer's layout, so the transcript ends above it and nothing covers a message.
 *
 * The line takes no room when it has nothing to show. Pills come and go on their own (a plugin
 * pill, the changes pill), so the track bar counts them and reports it before the paint: measured
 * widths come after it, and the end of the chat would jump on every switch. While hidden the line
 * is still mounted, out of the flow, so its pills keep counting.
 */
export function ComposerStatusLine({
  children,
  trailing,
  isTrailingLate = false,
  keepsRoom = false,
  onShownChange,
}: {
  /** The pane's tracks. */
  children: ReactNode;
  trailing: ReactNode;
  /**
   * The trailing pill came after the chat was drawn: alone, it stands over the chat's margin unless
   * a card is there.
   */
  isTrailingLate?: boolean;
  /** Holds the line's room while it is not known yet whether it has something to show. */
  keepsRoom?: boolean;
  /** Told whether the line has something to show, once drawn and at every change. */
  onShownChange?: (isShown: boolean) => void;
}): ReactElement {
  const [hasPills, setHasPills] = useState(false);
  const value = useMemo<ComposerStatusLineValue>(() => ({ reportPills: setHasPills }), []);
  const isShown = hasPills || trailing != null;
  useEffect(() => onShownChange?.(isShown), [isShown, onShownChange]);
  const visible = isShown || keepsRoom;
  const hasCardsAbove = useContext(ComposerCardsAboveContext);
  const isOverChat = isShown && !hasPills && !keepsRoom && isTrailingLate && !hasCardsAbove;
  const placement = !visible ? styles.hidden : isOverChat && styles.overChat;
  return (
    <ComposerStatusLineContext.Provider value={value}>
      <View
        style={[styles.line, placement]}
        pointerEvents={visible ? "box-none" : "none"}
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
        testID="composer-status-line"
      >
        <View style={styles.status}>{children}</View>
        {trailing != null ? (
          <View style={[styles.trailing, isOverChat && styles.trailingOverChat]}>{trailing}</View>
        ) : null}
      </View>
    </ComposerStatusLineContext.Provider>
  );
}

/** Height of the line and of every pill drawn in it. */
export const COMPOSER_STATUS_LINE_HEIGHT = 28;

/**
 * Takes a pill of the line to a 44 pt target. Most of it goes up: the composer starts 4 pt below
 * the line and would take a press there first. Above, the composer's slots leave 12.
 */
export const COMPOSER_STATUS_LINE_SLOP = { top: 12, bottom: 4, left: 0, right: 0 } as const;

const styles = StyleSheet.create((theme) => ({
  // The composer's slots sit `spacing[3]` apart; the line pulls the composer up to it, so it reads
  // as the composer's top edge rather than a row of its own.
  line: {
    flexDirection: "row",
    alignItems: "center",
    height: COMPOSER_STATUS_LINE_HEIGHT,
    marginBottom: -theme.spacing[2],
    gap: theme.spacing[2],
  },
  // Out of the flow, so the composer's gap does not count it.
  hidden: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    opacity: 0,
  },
  // Up by the room the line would take, into the empty margin under the last message. At the start:
  // the far end holds the time and the buttons of a message he sent last.
  overChat: {
    flexDirection: "row-reverse",
    marginTop: -(COMPOSER_STATUS_LINE_HEIGHT - theme.spacing[2] + theme.spacing[3]),
  },
  status: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
  },
  trailing: {
    flexShrink: 0,
  },
  trailingOverChat: {
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface0,
  },
}));

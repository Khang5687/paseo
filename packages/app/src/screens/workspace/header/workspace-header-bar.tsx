import { useMemo, type ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ScreenHeader } from "@/components/headers/screen-header";
import { ScreenTitle } from "@/components/headers/screen-title";
import {
  TitleActionButton,
  TitleActionGlyph,
  TitleActionLine,
  type TitleAction,
} from "@/components/headers/title-action";
import { TOUCH_TARGET } from "@/components/ui/control-geometry";
import { FLOATING_GAP } from "@/components/ui/floating-control";
import { useToolbarStyle } from "@/components/ui/toolbar-chrome";
import { useIsCompactFormFactor } from "@/constants/layout";

export interface WorkspaceHeaderBarProps {
  isLoading: boolean;
  title: string;
  titleTestID?: string;
  /** Sits beside the title, or under it on compact. Hidden while loading. */
  subtitle: ReactNode;
  /** Runs from anywhere on the title and subtitle. */
  titleAction?: TitleAction | null;
  /** Before the title. */
  leading: ReactNode;
  /** The overflow menu, right after the title. `null` when it is drawn elsewhere. */
  menu: ReactNode;
  /** The controls at the far end. */
  trailing: ReactNode;
}

/** The full workspace header. */
export function WorkspaceHeaderBar({
  isLoading,
  title,
  titleTestID = "workspace-header-title",
  subtitle,
  titleAction = null,
  leading,
  menu,
  trailing,
}: WorkspaceHeaderBarProps) {
  const isCompact = useIsCompactFormFactor();
  const toolbarStyle = useToolbarStyle();
  const isWideTouchPill = !isCompact && toolbarStyle === "pill";
  const left = useMemo(() => {
    const textGroupStyle = [
      styles.titleTextGroup,
      isCompact ? styles.titleTextGroupCompact : styles.titleTextGroupWide,
    ];
    return (
      <>
        {leading}
        <View
          style={[
            styles.titleContainer,
            isCompact ? styles.titleContainerCompact : styles.titleContainerWide,
          ]}
        >
          {isLoading ? (
            <View style={textGroupStyle}>
              <View style={styles.titleSkeleton} />
            </View>
          ) : (
            <View style={[textGroupStyle, titleAction && styles.titleTextGroupTarget]}>
              <TitleActionLine action={isCompact ? titleAction : null}>
                <ScreenTitle testID={titleTestID}>{title}</ScreenTitle>
              </TitleActionLine>
              {subtitle}
              {titleAction && !isCompact ? <TitleActionGlyph action={titleAction} /> : null}
              {titleAction ? <TitleActionButton action={titleAction} /> : null}
            </View>
          )}
          {menu ? (
            <View
              style={[
                styles.menuCluster,
                isCompact ? styles.menuClusterCompact : styles.menuClusterWide,
              ]}
            >
              {menu}
            </View>
          ) : null}
        </View>
      </>
    );
  }, [isCompact, leading, isLoading, title, titleTestID, subtitle, titleAction, menu]);
  const right = useMemo(() => {
    let trailingVariantStyle: StyleProp<ViewStyle> = styles.trailingWide;
    if (isCompact) {
      trailingVariantStyle = styles.trailingCompact;
    } else if (isWideTouchPill) {
      trailingVariantStyle = styles.trailingWideTouch;
    }
    return <View style={[styles.trailing, trailingVariantStyle]}>{trailing}</View>;
  }, [isCompact, isWideTouchPill, trailing]);
  return <ScreenHeader left={left} right={right} />;
}

const styles = StyleSheet.create((theme) => ({
  titleContainer: {
    flex: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
  },
  titleContainerCompact: {
    gap: theme.spacing[1],
  },
  titleContainerWide: {
    gap: theme.spacing[2],
  },
  titleTextGroup: {
    minWidth: 0,
    overflow: "hidden",
    flexShrink: 1,
    justifyContent: "flex-start",
  },
  titleTextGroupCompact: {
    flexGrow: 1,
    flexDirection: "column",
    alignItems: "stretch",
    gap: 0,
  },
  titleTextGroupWide: {
    flexGrow: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  titleTextGroupTarget: {
    minHeight: TOUCH_TARGET,
    justifyContent: "center",
  },
  titleSkeleton: {
    width: 220,
    maxWidth: "100%",
    height: 22,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    opacity: 0.25,
  },
  menuCluster: {
    flexDirection: "row",
    alignItems: "center",
  },
  menuClusterCompact: {
    gap: 0,
  },
  menuClusterWide: {
    gap: theme.spacing[2],
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
  },
  trailingCompact: {
    gap: theme.spacing[1],
  },
  trailingWide: {
    gap: theme.spacing[2],
  },
  trailingWideTouch: {
    gap: FLOATING_GAP,
  },
}));

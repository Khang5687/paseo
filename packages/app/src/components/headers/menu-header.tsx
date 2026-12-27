import type { ReactNode } from "react";
import { StyleSheet } from "react-native-unistyles";
import { ScreenHeader } from "./screen-header";
import { ScreenTitle } from "./screen-title";
import { CompactHeader } from "./compact-header";
import { SidebarMenuToggle } from "./sidebar-menu-toggle";
import { useIsCompactFormFactor } from "@/constants/layout";
import { VisitHistoryButtons } from "@/navigation/visit-history/buttons";

interface MenuHeaderProps {
  title?: string;
  rightContent?: ReactNode;
  borderless?: boolean;
  /** Off on a page that draws a Back of its own, so the screen never has two. */
  showsVisitHistory?: boolean;
  testID?: string;
}

export function MenuHeader({
  title,
  rightContent,
  borderless,
  showsVisitHistory = true,
  testID,
}: MenuHeaderProps) {
  const isCompact = useIsCompactFormFactor();
  if (isCompact) {
    return <CompactHeader navigation="menu" title={title} actions={rightContent} testID={testID} />;
  }
  return (
    <ScreenHeader
      left={
        <>
          <SidebarMenuToggle />
          {showsVisitHistory ? <VisitHistoryButtons /> : null}
          {title && <ScreenTitle>{title}</ScreenTitle>}
        </>
      }
      right={rightContent}
      leftStyle={styles.left}
      borderless={borderless}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  left: {
    gap: theme.spacing[2],
  },
}));

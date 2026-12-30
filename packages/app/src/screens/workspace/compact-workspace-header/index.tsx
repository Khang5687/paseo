import { useMemo, type ReactNode } from "react";
import { CenterVerticalBarSlot, CompactHeader } from "@/components/headers/compact-header";
import type { TitleAction } from "@/components/headers/title-action";
import {
  useVerticalBarUse,
  type VerticalBarGroupSpec,
  type VerticalBarTriggerItem,
} from "@/window-layout";

export { MobileWorkspaceTabSwitcher, MobileWorkspaceTabSwitcherTrigger } from "./tab-switcher";

/** Paired trigger and More-menu entry so an overflowable action can never drop its menu item. */
export interface OverflowableHeaderAction {
  trigger: ReactNode;
  overflowMenuItem: ReactNode;
}

interface CompactWorkspaceHeaderProps {
  headerVariant: "compact" | "full";
  isFocused: boolean;
  isLoading: boolean;
  title: string;
  /** A line under the title. */
  subtitle: ReactNode;
  titleAction?: TitleAction | null;
  /** Takes the menu button's place: the way back to the page that opened this chat. */
  leading?: ReactNode;
  /** The same way back where the menu button keeps its place. Leads the capsule. */
  backBesideMenu?: ReactNode;
  inDesktopTitlebar: boolean;
  /** Leads the capsule when the host has an active refusal notice, or `null`. */
  hostNotice: ReactNode;
  tabSwitcher: OverflowableHeaderAction | null;
  /** The focused chat's terminal drawer toggle, or `null`. The full header draws its own. */
  chatTerminal?: ReactNode;
  /** Compact workspace overflow menu (`⋯`, always last in the phone capsule). */
  mobileMenu: ReactNode;
  /** Desktop workspace overflow menu (`⋯`, always last in the unfolded landscape capsule). */
  desktopMenu: ReactNode;
  explorerAction: OverflowableHeaderAction | null;
}

/**
 * The compact workspace header and vertical-bar action groups.
 *
 * Capsule order is locked with `⋯` last:
 * - Phone (`compact`): `[back?, hostNotice?, tabSwitcher?, chatTerminal?, explorer, WorkspaceHeaderMenuMobile]`
 * - Unfolded landscape (`full`, `barUse === "actions"`): `[hostNotice?, explorer, WorkspaceHeaderMenuDesktop]`
 */
export function CompactWorkspaceHeader({
  headerVariant,
  isFocused,
  isLoading,
  title,
  subtitle,
  titleAction,
  leading,
  backBesideMenu,
  inDesktopTitlebar,
  hostNotice,
  tabSwitcher,
  chatTerminal,
  mobileMenu,
  desktopMenu,
  explorerAction,
}: CompactWorkspaceHeaderProps) {
  const barUse = useVerticalBarUse("center");
  const isCompactHeader = headerVariant === "compact";

  const barGroups = useMemo<readonly VerticalBarGroupSpec<ReactNode>[]>(() => {
    const triggers: VerticalBarTriggerItem<ReactNode>[] = [];
    if (isCompactHeader && backBesideMenu) {
      triggers.push({ id: "back", overflow: "never", node: backBesideMenu });
    }
    if (hostNotice) {
      triggers.push({ id: "host-notice", overflow: "never", node: hostNotice });
    }
    if (isCompactHeader && tabSwitcher) {
      triggers.push({
        id: "tab-switcher",
        overflow: "allowed",
        node: tabSwitcher.trigger,
        overflowMenuItem: tabSwitcher.overflowMenuItem,
      });
    }
    if (isCompactHeader && chatTerminal) {
      triggers.push({ id: "chat-terminal", overflow: "never", node: chatTerminal });
    }
    if (explorerAction) {
      triggers.push({
        id: "explorer",
        overflow: "allowed",
        node: explorerAction.trigger,
        overflowMenuItem: explorerAction.overflowMenuItem,
      });
    }
    triggers.push({
      id: "workspace-menu",
      overflow: "never",
      node: isCompactHeader ? mobileMenu : desktopMenu,
    });
    return [{ id: "workspace-actions", chrome: "capsule", triggers }];
  }, [
    backBesideMenu,
    chatTerminal,
    desktopMenu,
    explorerAction,
    hostNotice,
    isCompactHeader,
    mobileMenu,
    tabSwitcher,
  ]);

  if (isCompactHeader) {
    return (
      <CompactHeader
        navigation="menu"
        leading={leading}
        inDesktopTitlebar={inDesktopTitlebar}
        title={title}
        titleTestID="workspace-header-title"
        subtitle={subtitle}
        titleAction={titleAction}
        loading={isLoading}
        barGroups={barGroups}
        verticalBarActive={isFocused}
      />
    );
  }

  if (barUse !== "nothing") {
    return (
      <CenterVerticalBarSlot
        activeOverride={isFocused}
        navigation={null}
        bottomGroups={barGroups}
      />
    );
  }

  return null;
}

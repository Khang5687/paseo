import type { TFunction } from "i18next";
import type { LucideIcon } from "lucide-react-native";
import Blocks from "lucide-react-native/icons/blocks";
import type { ComponentType } from "react";
import { lucideIcon } from "@/components/ui/icon";
import { pluginIconComponent } from "@/plugins/icons";
import { builtinSidebarNavIcon, builtinSidebarNavLabelKey, type SidebarNavItem } from "./model";

export type SidebarNavIconComponent = ComponentType<{ size: number; color: string }>;

/** Plugin items register no icon, so they share this one; a legacy `addSidebarItem` keeps its own. */
export const PLUGIN_SIDEBAR_NAV_ICON: LucideIcon = Blocks;

/** The icon the phone's "Buttons to show" sheet shows for an item. */
export function sidebarNavItemIcon(item: SidebarNavItem): SidebarNavIconComponent {
  if (item.kind === "builtin") return lucideIcon(builtinSidebarNavIcon(item.id));
  return item.group.kind === "legacy"
    ? pluginIconComponent(item.group.icon)
    : PLUGIN_SIDEBAR_NAV_ICON;
}

export function sidebarNavItemLabel(t: TFunction, item: SidebarNavItem): string {
  return item.kind === "builtin" ? t(builtinSidebarNavLabelKey(item.id)) : item.group.title;
}

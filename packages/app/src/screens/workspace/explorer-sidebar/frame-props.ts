import type { ReactNode } from "react";

export interface ExplorerFrameProps {
  children: ReactNode;
  /** A changed file shown in the Explorer's place; the Explorer stays mounted behind it. */
  reader?: ReactNode;
  serverId: string;
  persistenceKey: string;
  isWorkspaceActive: boolean;
  surfaceSidebarColor?: string;
  surface0Color?: string;
}

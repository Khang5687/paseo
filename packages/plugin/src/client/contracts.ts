import type { WorkspaceRef, AgentRef, ProjectRef, TerminalRef } from "../refs.js";
import type { PluginText } from "../text.js";
import type { ComponentType } from "react";
import type { PluginPaseoApi } from "./reference-api.js";
import type { AgentTimelineItem, JsonValue } from "@getpaseo/protocol/agent-types";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import type { PluginFile } from "./file.js";
import type { PluginWorkspaceLayout } from "./workspace-layout.js";
import type {
  PluginComposer,
  PluginComposerItemContribution,
  PluginComposerSelector,
} from "./composer.js";
import type { PluginNewWorkspaceItemContribution } from "./new-workspace.js";
import type {
  PluginRpcContract,
  PluginSubscribeOptions,
  PluginSubscriptionContract,
  PluginSubscriptionHandle,
  PluginWireInput,
} from "../rpc.js";
import type {
  PluginButtonRegistration,
  PluginHeaderButtonContribution,
  PluginComposerPillContribution,
} from "./buttons.js";
import type {
  PluginTheme,
  PluginWorkspaceSnapshot,
  PluginAgentSnapshot,
  PluginThemeContribution,
  PluginAttachmentSourceContribution,
  PluginTimelineTransformResult,
  PluginCleanup,
} from "../contracts.js";
import type { PluginIconProps, PluginSerializableIcon } from "../icons.js";
import type { PluginNotificationOpenHandler } from "./notifications.js";

/** One encoded raster image. PNG, JPEG, or WebP; at most 16 MiB decoded from base64. */
export interface PluginSkinImage {
  base64: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
}

export interface PluginSkinContribution {
  id: string;
  /** Display name, 1–60 characters. */
  name: string;
  /** Cache key. Change it when the image changes so devices fetch the new bytes. */
  version: string;
  /** Whether the art reads as light or dark. Used for gallery filtering. */
  appearance: "light" | "dark";
  /** Point of the image to keep in view when it is cropped, each axis 0–1. Defaults to the center. */
  focal?: { x: number; y: number };
  /**
   * How strongly the art shows per area, each 0–1: `home` (new workspace), `workspace` (agent
   * chat), `utility` (settings, sessions, schedules). Paseo still enforces text contrast.
   */
  intensity?: { home?: number; workspace?: number; utility?: number };
  /**
   * Relative luminance (WCAG, 0–1) of the darkest and brightest 1% of pixels. When present Paseo
   * lets more of the art show; when absent it assumes pure black and pure white.
   */
  luminance?: { low: number; high: number };
  attribution?: { author?: string; license?: string; sourceUrl?: string };
  /** A small preview for the gallery, ideally about 512×288. */
  loadThumbnail?: () => Promise<PluginSkinImage>;
  /** The full image. Paseo downsizes it for the device before caching. */
  loadImage: () => Promise<PluginSkinImage>;
}

export interface PluginHostProps {
  theme: PluginTheme;
  host: {
    id: string;
    label: string;
  };
  layout: {
    compact: boolean;
    platform: "ios" | "android" | "web";
  };
}

export interface PluginHostNavigationActions {
  readonly openAgent: (input: {
    readonly agentId: string;
    readonly serverId?: string;
    /** Select only the destination host in the sidebar and clear project/label filters. */
    readonly focusHost?: boolean;
  }) => void;
  readonly openWorkspace: (input: {
    readonly workspaceId: string;
    readonly serverId?: string;
    /** Select only the destination host in the sidebar and clear project/label filters. */
    readonly focusHost?: boolean;
  }) => void;
}

interface PluginNavigableHostProps extends PluginHostProps {
  /** Client-owned navigation. Undefined on older hosts; hide dependent affordances when absent. */
  readonly navigation?: PluginHostNavigationActions & {
    /** This client supports the focusHost option on agent/workspace navigation. */
    readonly supportsFocusHost?: boolean;
    /** Present only on Electron. The browser runs locally; serverId selects workspace ownership. */
    readonly openBrowser?: (input: {
      readonly url: string;
      readonly workspaceId: string;
      readonly serverId?: string;
    }) => void;
  };
}

/** String keys and values: params travel in the screen's URL. */
export type PluginScreenParams = Record<string, string>;

export interface PluginOpenScreenInput {
  screenId: string;
  params?: PluginScreenParams;
}

export interface PluginScreenLocation {
  screenId: string;
  params: PluginScreenParams;
}

export interface PluginSurfaceProps extends PluginNavigableHostProps {}

export interface PluginScreenProps extends PluginSurfaceProps {
  /** The params the screen was opened with; `{}` when none. */
  params: PluginScreenParams;
}

export interface PluginPopoverProps extends PluginHostProps {
  close(): void;
  openScreen(input: PluginOpenScreenInput): void;
}

/** The chat the user has open: its workspace and, when a chat tab has focus, its agent. */
export interface PluginActiveRefs {
  workspace: WorkspaceRef | null;
  agent: AgentRef | null;
}

/** A count or a dot on a sidebar row or project rail button. */
export interface PluginBadge {
  /** The number to show. Omit it for a dot. */
  count?: number;
  /** "attention" is red, for something late or failing; "warning" is amber, for something soon. */
  tone: "attention" | "warning";
}

export interface PluginSidebarItemProps extends PluginHostProps {
  /** The chat open in the app, on any host. Null fields when none is open. */
  active: PluginActiveRefs;
  /** This plugin's screen open on this item's host, with its params, else null. */
  currentScreen: PluginScreenLocation | null;
  openScreen(input: PluginOpenScreenInput): void;
  /** Anchored to the item on wide layouts; a bottom sheet on compact layouts. */
  openPopover(Content: ComponentType<PluginPopoverProps>): void;
}

export interface PluginSidebarItemContribution<Text extends PluginText = string> {
  id: string;
  /** Settings row label, accessibility label, and default label for SidebarRow. */
  title: Text;
  Component: ComponentType<PluginSidebarItemProps>;
}

/**
 * One button on the desktop project rail, below the projects: an icon that opens one of the
 * plugin's screens. The open rail shows its title beside the icon. Phones have no rail.
 */
export interface PluginProjectRailItemContribution<Text extends PluginText = string> {
  id: string;
  /** Tooltip, open-rail label, and accessibility label. */
  title: Text;
  icon: PluginIcon;
  /** The `addScreen` id the button opens. The button shows as selected while it is open. */
  screen: string;
  /**
   * A React hook, called while the button renders inside the plugin's runtime, so it may use the
   * plugin's data hooks. Return null for no badge.
   */
  useBadge?: () => PluginBadge | null;
}

export interface PluginSidebarViewProps extends Pick<PluginHostProps, "theme" | "layout"> {
  active: PluginActiveRefs;
  navigation: {
    openWorkspace(ref: WorkspaceRef): void;
    openAgent(ref: AgentRef): void;
    openTerminal(ref: TerminalRef): void;
    openProject(ref: ProjectRef): void;
  };
  dismiss(): void;
}

export interface PluginSidebarViewContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  description?: Text;
  Component: ComponentType<PluginSidebarViewProps>;
}

export interface PluginWorkspaceRowBadgeItemProps extends PluginHostProps {
  workspaceId: string;
}

/**
 * Part of the line under a workspace's title in the sidebar, on every workspace of the plugin's host.
 * Render `WorkspaceRowBadge`, or nothing when there is nothing to say about this workspace.
 */
export interface PluginWorkspaceRowBadgeItemContribution<Text extends PluginText = string> {
  id: string;
  /** The item's toggle in the sidebar's Show menu. */
  title: Text;
  icon: PluginIcon;
  Component: ComponentType<PluginWorkspaceRowBadgeItemProps>;
}

export interface PluginNeedsYouItemProps extends PluginHostProps {
  /** What `useCount` last returned; always above 0 while the row shows. */
  count: number;
  openScreen(input: PluginOpenScreenInput): void;
}

/**
 * Things that wait on the owner, counted into Needs you: the rail's Needs you number and a row on
 * its page. The app calls `useCount` as a React hook for as long as it runs, on one host's copy of
 * the plugin; keep it cheap. The page draws `Component` only while the count is above 0.
 */
export interface PluginNeedsYouItemContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginIcon;
  useCount: (props: PluginHostProps) => number;
  Component: ComponentType<PluginNeedsYouItemProps>;
}

/**
 * A Lucide icon name, inline SVG markup, or a component. Components receive the surface's size
 * and color; buttons widen the props with their host and target context.
 */
export type PluginIcon<Props extends PluginIconProps = PluginIconProps> =
  | PluginSerializableIcon
  | ComponentType<Props>;

export interface PluginProviderIconProps {
  provider: string;
  /** Target host ID. Defaults to the current plugin installation's host. */
  hostId?: string;
  size?: number;
  color?: string;
}

export type PluginPanelLocation = "workspace" | "explorer";

export interface PluginOpenPanelOptions {
  location?: PluginPanelLocation;
}

interface PluginWorkspacePanelBase<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginIcon;
  locations?: readonly PluginPanelLocation[];
}

export interface PluginTab {
  /** This tab in its workspace's layout, as `useWorkspaceLayout` reads and arranges it. */
  readonly id: string;
  /** Shows the tab's unsaved dot and asks before closing. */
  setModified(modified: boolean): void;
  /** Opaque persisted JSON. Undefined until written; the panel validates it. */
  readonly state: unknown;
  setState(state: JsonValue): void;
}

export interface PluginPanelProps<Params> extends PluginNavigableHostProps {
  workspaceId: string;
  readonly params: Readonly<Params>;
  revision: number;
  tab: PluginTab;
}
export interface PluginWorkspacePanelParams {}
export interface PluginAgentPanelParams {
  readonly agentId: string;
}
export interface PluginFilePanelParams {
  readonly path: string;
  readonly lineStart?: number;
  readonly lineEnd?: number;
}
export interface PluginWorkspacePanelProps extends PluginPanelProps<PluginWorkspacePanelParams> {
  // COMPAT(pluginPanelFlatProps): added in v0.13.0, remove after 2027-04-23
  /** @deprecated Use the panel registration to select the context. */
  context: "workspace";
}
export interface PluginAgentPanelProps extends PluginPanelProps<PluginAgentPanelParams> {
  // COMPAT(pluginPanelFlatProps): added in v0.13.0, remove after 2027-04-23
  /** @deprecated Use the panel registration to select the context. */
  context: "agent";
  // COMPAT(pluginPanelFlatProps): added in v0.13.0, remove after 2027-04-23
  /** @deprecated Read `params.agentId`. */
  agentId: string;
}
export interface PluginFilePanelProps extends PluginPanelProps<PluginFilePanelParams> {
  file: PluginFile;
}

export interface PluginFilePanelContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginIcon;
  /** Extensions without the dot, case-insensitive, and exact filenames. */
  files: { extensions: readonly string[]; filenames?: readonly string[] };
  Component: ComponentType<PluginFilePanelProps>;
}

export interface PluginClientOpenPanelOptions extends PluginOpenPanelOptions {
  workspaceId: string;
  agentId?: string;
}

// COMPAT(pluginSidebarAliases): added in v0.11.0, remove after 2027-03-29
interface PluginClientContextAliases {
  /** @deprecated Use `addScreen`. */
  addSurface(id: string, Component: ComponentType<PluginSurfaceProps>): PluginCleanup;
  /** @deprecated Use `addSidebarHeaderItem`. */
  addSidebarItem(contribution: PluginSidebarContribution<PluginText>): PluginCleanup;
}

export interface PluginClientContext extends PluginCommandCapabilities, PluginClientContextAliases {
  readonly i18n: import("./translations.js").PluginI18n;
  /** Play a base64-encoded audio file on this client; resolves when playback ends. */
  playAudio(source: { base64: string; mimeType: string }): Promise<void>;
  addSettingsScreen(contribution: PluginSettingsScreenContribution<PluginText>): PluginCleanup;
  addScreen(contribution: PluginScreenContribution<PluginText>): PluginCleanup;
  addSidebarView(contribution: PluginSidebarViewContribution<PluginText>): PluginCleanup;
  addSidebarHeaderItem(contribution: PluginSidebarItemContribution<PluginText>): PluginCleanup;
  addSidebarFooterItem(contribution: PluginSidebarItemContribution<PluginText>): PluginCleanup;
  addProjectRailItem(contribution: PluginProjectRailItemContribution<PluginText>): PluginCleanup;
  addAgentPanel(contribution: PluginAgentPanelContribution<PluginText>): PluginCleanup;
  addWorkspaceRowBadgeItem(
    contribution: PluginWorkspaceRowBadgeItemContribution<PluginText>,
  ): PluginCleanup;
  addNeedsYouItem(contribution: PluginNeedsYouItemContribution<PluginText>): PluginCleanup;
  addWorkspacePanel(contribution: PluginWorkspacePanelContribution<PluginText>): PluginCleanup;
  addCommandCenterItem(
    contribution: PluginCommandCenterItemContribution<PluginText>,
  ): PluginCleanup;
  addSlashCommand(contribution: PluginClientSlashCommandContribution<PluginText>): PluginCleanup;
  addHeaderButton(
    contribution: PluginHeaderButtonContribution<PluginText>,
  ): PluginButtonRegistration<PluginText>;
  addComposerPill(
    contribution: PluginComposerPillContribution<PluginText>,
  ): PluginButtonRegistration<PluginText>;
  addAttachmentSource(contribution: PluginAttachmentSourceContribution<PluginText>): PluginCleanup;
  addComposerItem(contribution: PluginComposerItemContribution): PluginCleanup;
  addNewWorkspaceItem(contribution: PluginNewWorkspaceItemContribution): PluginCleanup;
  addTheme(contribution: PluginThemeContribution<PluginText>): PluginCleanup;
  addFilePanel(contribution: PluginFilePanelContribution<PluginText>): PluginCleanup;
  /**
   * Add background art to Settings → Appearance → Background. Paseo copies the image into a
   * device-local cache the first time a user picks the skin, so it keeps rendering while the host
   * is offline. Feature-detect with `typeof client.addSkin === "function"` on older apps.
   */
  addSkin(contribution: PluginSkinContribution): PluginCleanup;
  /**
   * Make one of this plugin's registered skins the active background on this device. Resolves after
   * the image is cached and applied; rejects when the id was never registered or the image fails
   * to load.
   */
  applySkin(id: string): Promise<void>;
  addTimelineTransformer<ItemType extends AgentTimelineItem["type"]>(
    contribution: PluginTimelineTransformerContribution<ItemType>,
  ): PluginCleanup;
  addTimelineRenderer<Schema extends ZodType>(
    contribution: PluginTimelineRendererContribution<Schema>,
  ): PluginCleanup;
  onNotificationOpen(handler: PluginNotificationOpenHandler): PluginCleanup;
  /**
   * A handle on a workspace's panes and tabs on this client, for any workspace of the plugin's
   * host. Components use `useWorkspaceLayout`, which returns the same handle.
   */
  workspaceLayout(workspaceId: string): PluginWorkspaceLayout;
  // COMPAT(pluginOpenPanel): added in v0.18.3, remove after 2027-05-01
  /**
   * @deprecated Use `workspaceLayout(workspaceId).open({ panelId }, { placement })`, then
   * `navigation.openWorkspace` when the user is somewhere else.
   */
  openPanel(id: string, options: PluginClientOpenPanelOptions): void;
  /**
   * Subscribes to a plugin subscription on this client's host. Paseo re-subscribes after a
   * reconnect and releases what is left when the plugin stops.
   */
  subscribe<InputSchema extends ZodType, EventSchema extends ZodType>(
    contract: PluginSubscriptionContract<InputSchema, EventSchema>,
    input: PluginWireInput<ZodInput<InputSchema>>,
    onEvent: (event: ZodOutput<EventSchema>) => void,
    options?: PluginSubscribeOptions,
  ): PluginSubscriptionHandle;
}

export type PluginClientContribution = (client: PluginClientContext) => PluginCleanup;

export type PluginWorkspacePanelContribution<Text extends PluginText = string> =
  | (PluginWorkspacePanelBase<Text> & {
      // COMPAT(pluginPanelFlatProps): added in v0.13.0, remove after 2027-04-23
      /** @deprecated Omit context. */
      context?: "workspace";
      Component: ComponentType<PluginWorkspacePanelProps>;
    })
  | (PluginWorkspacePanelBase<Text> & {
      // COMPAT(pluginAgentPanelAlias): added in v0.13.0, remove after 2027-04-23
      /** @deprecated Register with `addAgentPanel`. */
      context: "agent";
      Component: ComponentType<PluginAgentPanelProps>;
    });

export interface PluginAgentPanelContribution<
  Text extends PluginText = string,
> extends PluginWorkspacePanelBase<Text> {
  Component: ComponentType<PluginAgentPanelProps>;
}

export interface PluginSettingsScreenContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginIcon;
  Component: ComponentType<PluginSurfaceProps>;
  /**
   * Also link this screen from Settings → Appearance → Background, as a place to find more
   * skins. Use it for a screen that browses and installs skins registered with `addSkin`.
   */
  skinCatalog?: boolean;
}

/** The screen header's title: fixed, or derived from the params the screen was opened with. */
export type PluginScreenTitle<Text extends PluginText = string> =
  | Text
  | ((params: PluginScreenParams) => Text);

export interface PluginScreenContribution<Text extends PluginText = string> {
  id: string;
  title: PluginScreenTitle<Text>;
  Component: ComponentType<PluginScreenProps>;
}

export interface PluginSurfaceContribution {
  id: string;
  Component: ComponentType<PluginSurfaceProps>;
}

/** @deprecated Use `PluginSidebarItemContribution` with `addSidebarHeaderItem`. */
export interface PluginSidebarContribution<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginIcon;
  surface: string;
}

export type PluginTimelineTransformerContribution<
  ItemType extends AgentTimelineItem["type"] = AgentTimelineItem["type"],
> = ItemType extends AgentTimelineItem["type"]
  ? {
      id: string;
      query: {
        itemType: ItemType;
      };
      transform(input: {
        item: Extract<AgentTimelineItem, { type: ItemType }>;
        phase: "streaming" | "complete";
      }): PluginTimelineTransformResult | undefined;
    }
  : never;

export interface PluginTimelineItemProps<Data = unknown> extends PluginHostProps {
  agentId: string;
  item: {
    type: "plugin";
    kind: string;
    version: number;
    data: Data;
  };
  timestamp: Date;
}

export interface PluginTimelineRendererContribution<Schema extends ZodType = ZodType> {
  kind: string;
  version: number;
  schema: Schema;
  Component: ComponentType<PluginTimelineItemProps<ZodOutput<Schema>>>;
}

export interface PluginCommandCapabilities {
  paseo: PluginPaseoApi;
  rpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
    input: PluginWireInput<ZodInput<InputSchema>>,
  ): Promise<ZodOutput<OutputSchema>>;
  openScreen(input: PluginOpenScreenInput): void;
  /** The composers `selector` names, whether or not their tabs are open; see `useComposers`. */
  composers(selector: PluginComposerSelector): readonly PluginComposer[];
  /** @deprecated Use `openScreen`. */
  openSurface(id: string): void;
  openSettings(id: string): void;
}

export interface PluginGlobalCommandContext extends PluginCommandCapabilities {
  context: "global";
}

export interface PluginWorkspaceCommandContext extends PluginCommandCapabilities {
  context: "workspace";
  workspace: PluginWorkspaceSnapshot;
  /** The panes and tabs of `workspace`. */
  workspaceLayout: PluginWorkspaceLayout;
  // COMPAT(pluginOpenPanel): added in v0.18.3, remove after 2027-05-01
  /** @deprecated Use `workspaceLayout.open({ panelId }, { placement })`. */
  openPanel(id: string, options?: PluginOpenPanelOptions): void;
}

export interface PluginAgentCommandContext extends PluginCommandCapabilities {
  context: "agent";
  workspace: PluginWorkspaceSnapshot;
  agent: PluginAgentSnapshot;
  /** The panes and tabs of `workspace`. */
  workspaceLayout: PluginWorkspaceLayout;
  // COMPAT(pluginOpenPanel): added in v0.18.3, remove after 2027-05-01
  /**
   * @deprecated Use `workspaceLayout.open({ panelId }, { placement })`. An agent panel takes
   * `params: { agentId: agent.id }`.
   */
  openPanel(id: string, options?: PluginOpenPanelOptions): void;
}

interface PluginCommandCenterItemBase<Text extends PluginText = string> {
  id: string;
  title: Text;
  icon: PluginIcon;
  keywords?: readonly string[];
}

export type PluginCommandCenterItemContribution<Text extends PluginText = string> =
  | (PluginCommandCenterItemBase<Text> & {
      context: "global";
      onSelect(context: PluginGlobalCommandContext): void | Promise<void>;
    })
  | (PluginCommandCenterItemBase<Text> & {
      context: "workspace";
      onSelect(context: PluginWorkspaceCommandContext): void | Promise<void>;
    })
  | (PluginCommandCenterItemBase<Text> & {
      context: "agent";
      onSelect(context: PluginAgentCommandContext): void | Promise<void>;
    });

interface PluginClientSlashCommandBase<Text extends PluginText = string> {
  name: string;
  description: Text;
  argumentHint: Text;
}

export type PluginClientSlashCommandContribution<Text extends PluginText = string> =
  | (PluginClientSlashCommandBase<Text> & {
      context: "workspace";
      onSubmit(context: PluginWorkspaceCommandContext & { args: string }): void | Promise<void>;
    })
  | (PluginClientSlashCommandBase<Text> & {
      context: "agent";
      onSubmit(context: PluginAgentCommandContext & { args: string }): void | Promise<void>;
    });

export type SettingsState<Schema extends ZodType> = (
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "invalid"; error: string; revision: string }
  | { status: "ready"; values: ZodOutput<Schema>; revision: string }
) & {
  saving: boolean;
  saveError: string | null;
  /** Save an entire document against the revision currently displayed. Never throws. */
  save(values: ZodOutput<Schema>, revision: string): Promise<boolean>;
  reset(): Promise<boolean>;
  reload(): Promise<void>;
};

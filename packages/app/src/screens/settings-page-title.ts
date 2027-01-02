import type { SettingsView } from "@/navigation/settings-navigation";
import type { HostSectionSlug, SettingsSectionSlug } from "@/utils/host-routes";

export const SECTION_TITLE_KEYS: Record<SettingsSectionSlug, string> = {
  general: "settings.sections.general",
  hosts: "settings.sections.hosts",
  appearance: "settings.sections.appearance",
  sidebar: "settings.sections.sidebar",
  chat: "settings.sections.chatAndPanes",
  shortcuts: "settings.sections.shortcuts",
  notifications: "settings.sections.notifications",
  about: "settings.sections.about",
};

export const HOST_SECTION_TITLE_KEYS: Record<HostSectionSlug, string> = {
  providers: "settings.hostSections.providers",
  "agent-profiles": "settings.hostSections.agentProfiles",
  tools: "settings.hostSections.tools",
  projects: "settings.projects",
  workspaces: "settings.hostSections.workspaces",
  voice: "settings.hostSections.voice",
  usage: "settings.hostSections.usage",
  terminals: "settings.hostSections.terminals",
  plugins: "settings.hostSections.plugins",
  devices: "devices.title",
  "mcp-server": "mcpServer.title",
  daemon: "settings.hostSections.daemon",
};

/** The title over a settings page. Kept out of the settings screen, which loads later than this. */
export function settingsPageTitleKey(view: SettingsView): string {
  switch (view.kind) {
    case "root":
      return "settings.title";
    case "section":
      return SECTION_TITLE_KEYS[view.section];
    case "host":
      return HOST_SECTION_TITLE_KEYS[view.section];
    case "clientHost":
      return SECTION_TITLE_KEYS.hosts;
    case "project":
      return HOST_SECTION_TITLE_KEYS.projects;
    case "provider":
      return HOST_SECTION_TITLE_KEYS.providers;
    case "agentProfile":
      return HOST_SECTION_TITLE_KEYS["agent-profiles"];
  }
}

import type { PluginHandlerContext } from "@getpaseo/plugin/server";

/** The id of the account of the person whose machine this is. Plugins, schedules and the daemon have other ids. */
const OWNER_ACCOUNT = "owner";

/** `via` is newer than the installed @getpaseo/plugin: the host a call came through, and who opened the way there. */
export type Caller = Pick<PluginHandlerContext, "account"> & {
  origin: PluginHandlerContext["origin"] & { readonly via?: { readonly openedBy?: string } };
};

/**
 * A person in a Paseo app. An agent, a schedule or another plugin that reaches the RPC is not one.
 *
 * The Mac app opens this machine's chats through the Mac's Paseo. That Paseo says who opened the way: "owner" for
 * him, "mcp" for an agent's tools, "plugin:<id>" for a plugin. An older Paseo on either side does not say; it marks
 * the owner `service`, and only his id is left to go by. Such a call still counts, or he could not answer.
 */
export function isOwner({ account, origin }: Caller): boolean {
  if (origin.agentId || origin.scheduleId || origin.transport === "plugin" || origin.transport === "hub") return false;
  const openedBy = origin.via?.openedBy;
  if (openedBy !== undefined && openedBy !== OWNER_ACCOUNT) return false;
  return !account.service || account.id === OWNER_ACCOUNT;
}

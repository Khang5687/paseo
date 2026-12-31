/**
 * A hint for each host whose name another host also has: its server id, the one thing two hosts
 * never share. Hosts with a name of their own get no entry, so labels change only on a clash.
 */
export function buildHostNameHints(
  hosts: readonly { serverId: string; label: string }[],
): Map<string, string> {
  const nameKeys = hosts.map((host) => host.label.trim().toLowerCase());
  const countByName = new Map<string, number>();
  for (const nameKey of nameKeys) {
    countByName.set(nameKey, (countByName.get(nameKey) ?? 0) + 1);
  }
  const hints = new Map<string, string>();
  hosts.forEach((host, index) => {
    if ((countByName.get(nameKeys[index] ?? "") ?? 0) > 1) {
      hints.set(host.serverId, host.serverId);
    }
  });
  return hints;
}

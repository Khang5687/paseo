import { URL } from "node:url";

/** Where the pages of the sites with a name of their own are. */
const HOSTS = new Map([
  ["xda", ["xdaforums.com", "forum.xda-developers.com"]],
  ["github", ["github.com"]],
  ["x", ["x.com", "twitter.com"]],
  ["reddit", ["reddit.com"]],
  ["youtube", ["youtube.com", "youtu.be"]],
  ["hn", ["news.ycombinator.com"]],
  ["linkedin", ["linkedin.com"]],
  ["facebook", ["facebook.com", "fb.com"]],
]);

/**
 * The site as the card shows it, or null when the page is not an https page of it. Any other site goes by the page's
 * own host: a name from the agent could say one site and open another.
 */
export function siteOf(site: string, page: string): string | null {
  if (!URL.canParse(page)) return null;
  const { protocol, hostname, username } = new URL(page);
  if (protocol !== "https:" || username !== "") return null;
  const hosts = HOSTS.get(site);
  if (!hosts) return hostname.replace(/^www\./, "");
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`)) ? site : null;
}

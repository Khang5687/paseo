import { URL } from "node:url";
import { agentPosts } from "../shared/post";

const XDA = ["xdaforums.com", "forum.xda-developers.com"];

/** An https page, and where an agent posts, one of that site. */
export function isPageOf(site: string, page: string): boolean {
  if (!URL.canParse(page)) return false;
  const { protocol, hostname } = new URL(page);
  if (protocol !== "https:") return false;
  return !agentPosts(site) || XDA.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

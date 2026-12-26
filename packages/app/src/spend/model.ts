import type { SpendChat } from "@getpaseo/protocol/spend/schemas";

export type SpendPeriod = "today" | "week";

/** The range starts in this device's time zone: midnight today, and Monday midnight this week. */
export function spendPeriodStarts(now: Date): { todayStartMs: number; weekStartMs: number } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysSinceMonday = (today.getDay() + 6) % 7;
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysSinceMonday);
  return { todayStartMs: today.getTime(), weekStartMs: monday.getTime() };
}

export interface SpendHostReport {
  serverId: string;
  chats: readonly SpendChat[];
  unknownToday: number;
  unknownWeek: number;
}

export interface SpendChatRow {
  key: string;
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  title: string | null;
  archived: boolean;
  usd: number;
}

export interface SpendProjectRow {
  key: string;
  serverId: string;
  projectId: string | null;
  name: string | null;
  usd: number;
  /** Biggest first. */
  chats: SpendChatRow[];
}

export interface SpendView {
  totalUsd: number;
  /** Chats that worked in the range but whose provider reports no cost. */
  unknownChats: number;
  /** Biggest first; projects and chats that spent nothing in the range are left out. */
  projects: SpendProjectRow[];
}

function byUsdDesc(a: { usd: number }, b: { usd: number }): number {
  return b.usd - a.usd;
}

/** One host's chats grouped by project, every host together, for one period. */
export function buildSpendView(
  reports: readonly SpendHostReport[],
  period: SpendPeriod,
): SpendView {
  const projects = new Map<string, SpendProjectRow>();
  let totalUsd = 0;
  let unknownChats = 0;
  for (const report of reports) {
    unknownChats += period === "today" ? report.unknownToday : report.unknownWeek;
    for (const chat of report.chats) {
      const usd = period === "today" ? chat.todayUsd : chat.weekUsd;
      if (usd <= 0) continue;
      totalUsd += usd;
      const groupId = chat.projectId ?? "";
      const key = `${report.serverId}:${groupId}`;
      let project = projects.get(key);
      if (!project) {
        project = {
          key,
          serverId: report.serverId,
          projectId: chat.projectId,
          name: chat.projectName,
          usd: 0,
          chats: [],
        };
        projects.set(key, project);
      }
      project.usd += usd;
      project.chats.push({
        key: `${report.serverId}:${chat.agentId}`,
        serverId: report.serverId,
        agentId: chat.agentId,
        workspaceId: chat.workspaceId,
        title: chat.title,
        archived: chat.archived,
        usd,
      });
    }
  }
  const rows = [...projects.values()].sort(byUsdDesc);
  for (const row of rows) row.chats.sort(byUsdDesc);
  return { totalUsd, unknownChats, projects: rows };
}

/** One chat's own spend, for its ⋯ menu. Null when the host has no record of it. */
export function findChatSpend(
  report: SpendHostReport | undefined,
  agentId: string,
): { todayUsd: number; weekUsd: number } | null {
  const chat = report?.chats.find((entry) => entry.agentId === agentId);
  return chat ? { todayUsd: chat.todayUsd, weekUsd: chat.weekUsd } : null;
}

/** Dollars typed by hand: "5", "2.50", "$7". Null when it is not a positive amount. */
export function parseSpendAmount(text: string): number | null {
  const value = Number(text.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100) / 100;
}

/** A whole, positive count of minutes or hours. Null otherwise. */
export function parseSpendWindow(text: string): number | null {
  const value = Number(text.trim());
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
}

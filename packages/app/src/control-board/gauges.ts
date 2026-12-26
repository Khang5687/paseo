import { usedPercent, resolveUsageSnapshot } from "@/usage/model";
import {
  effectiveUsagePins,
  usageReportsOn,
  type UsagePreferences,
  type UsageWindowPin,
} from "@/usage/preferences";
import type { UsageReportEntry, UsageWindow } from "@/usage/types";

// The plan-limit gauges on the board's strip (docs/control-board.md). The board shows the windows
// the user pinned for the sidebar Usage item, read from every connected host, at most two on a
// phone and four on a tablet.

export type GaugeTone = "normal" | "amber" | "red";

export const GAUGE_AMBER_PCT = 80;
export const GAUGE_RED_PCT = 95;

/** Amber from 80 % used, red from 95 %. */
export function gaugeTone(usedPct: number): GaugeTone {
  if (usedPct >= GAUGE_RED_PCT) return "red";
  if (usedPct >= GAUGE_AMBER_PCT) return "amber";
  return "normal";
}

export interface BoardGauge {
  key: string;
  /** The window's short name, after the source when gauges of more than one account show. */
  label: string;
  /** The account, for the readout's accessible label: "Claude (work)". */
  account: string;
  /** Always the share used, 0 to 100: the gauge fills as the limit nears. */
  usedPct: number;
  resetsAt: string | null;
  tone: GaugeTone;
}

interface Candidate {
  key: string;
  accountKey: string;
  sourceLabel: string;
  account: string;
  window: UsageWindow;
  usedPct: number;
  successfulAt: string;
  order: number;
}

function windowShortLabel(window: UsageWindow): string {
  return window.shortLabel || window.label;
}

/**
 * The gauges to show from every host's reports. The same account on two hosts shows once, from
 * the fresher report. Over `max`, the most-used windows stay, in pin order.
 */
export function pickBoardGauges(input: {
  hosts: readonly (readonly UsageReportEntry[])[];
  preferences: UsagePreferences;
  max: number;
}): BoardGauge[] {
  const byKey = new Map<string, Candidate>();
  let order = 0;
  for (const reports of input.hosts) {
    const pins = effectiveUsagePins(input.preferences, reports).filter(
      (pin): pin is UsageWindowPin => "windowId" in pin,
    );
    for (const entry of usageReportsOn(reports, input.preferences)) {
      const snapshot = resolveUsageSnapshot(entry);
      if (!snapshot) continue;
      const accountKey = `${entry.sourceId}\u0000${entry.account.label ?? ""}`;
      for (const pin of pins) {
        if (pin.sourceId !== entry.sourceId) continue;
        const window = snapshot.report.windows.find((candidate) => candidate.id === pin.windowId);
        const used = window ? usedPercent(window) : null;
        if (!window || used === null) continue;
        const key = `${accountKey}\u0000${window.id}`;
        const existing = byKey.get(key);
        if (existing && existing.successfulAt >= snapshot.successfulAt) continue;
        byKey.set(key, {
          key,
          accountKey,
          sourceLabel: entry.sourceLabel,
          account: entry.account.label
            ? `${entry.sourceLabel} (${entry.account.label})`
            : entry.sourceLabel,
          window,
          usedPct: Math.max(0, Math.min(100, used)),
          successfulAt: snapshot.successfulAt,
          order: existing?.order ?? order++,
        });
      }
    }
  }
  const candidates = [...byKey.values()];
  const kept =
    candidates.length <= input.max
      ? candidates
      : [...candidates]
          .sort((a, b) => b.usedPct - a.usedPct || a.order - b.order)
          .slice(0, input.max);
  kept.sort((a, b) => a.order - b.order);
  const manyAccounts = new Set(kept.map((candidate) => candidate.accountKey)).size > 1;
  return kept.map((candidate) => ({
    key: candidate.key,
    label: manyAccounts
      ? `${candidate.sourceLabel} ${windowShortLabel(candidate.window)}`
      : windowShortLabel(candidate.window),
    account: candidate.account,
    usedPct: candidate.usedPct,
    resetsAt: candidate.window.resetsAt ?? null,
    tone: gaugeTone(candidate.usedPct),
  }));
}

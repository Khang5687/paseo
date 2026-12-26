import type { AggregateLoadState, AggregatedSchedule } from "@/schedules/aggregated-schedules";

export type SchedulesScreenBodyState =
  | { kind: "loading" }
  | { kind: "load-error" }
  | { kind: "away" }
  | { kind: "empty" }
  | { kind: "content" };

export function resolveSchedulesScreenBodyState(input: {
  loadState: AggregateLoadState<AggregatedSchedule>;
  showLoadError: boolean;
  /** A host whose schedules the page would show is on its first try. */
  isOpening: boolean;
}): SchedulesScreenBodyState {
  if (input.showLoadError) {
    return { kind: "load-error" };
  }
  if (input.loadState.status === "loading") {
    return { kind: "loading" };
  }
  if (input.loadState.status === "away") {
    return { kind: "away" };
  }
  if (input.loadState.data.length === 0) {
    return { kind: input.isOpening ? "loading" : "empty" };
  }
  return { kind: "content" };
}

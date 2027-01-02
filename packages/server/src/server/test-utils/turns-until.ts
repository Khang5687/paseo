import { setImmediate as nextTurn } from "node:timers/promises";

/** How many turns of the event loop other work got before `work` settled. */
export async function turnsUntil(
  work: Promise<unknown>,
  onTurn: () => void = () => {},
): Promise<number> {
  const state = { settled: false };
  const settle = () => {
    state.settled = true;
  };
  work.then(settle, settle);
  for (let turns = 0; ; turns++) {
    await nextTurn();
    if (state.settled) return turns;
    onTurn();
  }
}

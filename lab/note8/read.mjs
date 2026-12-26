// Turns what a meter saw into times. A log is one entry per change: { t, status, sig, seen }.
// `sig` names the marked match, `seen` says it is on screen, `status` is the find bar's own text.

const since = (entry, start) => (entry ? entry.t - start : null);
/** Still searching: the bar says so, or its count may still grow ("1 of 12+"). */
export const isBusy = (status) => /…|\.\.\.|\+$/.test(status);
const numbers = (status) => (status.match(/\d+/g) ?? []).map(Number);
export const placeOf = (status) => (/…|\.\.\./.test(status) ? null : (numbers(status)[0] ?? null));
const totalOf = (status) => (!status || isBusy(status) || status === "Failed" ? null : (numbers(status).at(-1) ?? 0));

/** When the first match was marked on screen, when the count reached its last value, and what the bar said. */
export function readSearch({ start, log }) {
  const after = log.filter(({ t }) => t >= start);
  // Nothing changed after the last key: the answer to the letters before it was already right.
  if (after.length === 0 && log.length > 0) after.push({ ...log.at(-1), t: start });
  const end = after.at(-1);
  const total = end ? totalOf(end.status) : null;
  const from = after.findLastIndex(({ status }) => totalOf(status) !== total) + 1;
  return {
    // A mark that was there and then left the screen was not found.
    first: end?.seen ? since(after.find(({ sig, seen }) => sig && seen), start) : null,
    marked: since(after.find(({ sig }) => sig), start),
    // The bar says a place, "1 of 12", also while the count may still grow.
    said: since(after.find(({ status }) => placeOf(status) !== null), start),
    // No matches: the words themselves are the answer.
    count: end && !isBusy(end.status) ? since(after[from], start) : null,
    status: end?.status ?? "",
  };
}
/** When the bar said another place and another match was marked on screen. */
export function readStep({ start, log }, before) {
  const after = log.filter(({ t }) => t >= start);
  const old = log.findLast(({ t }) => t < start)?.sig;
  const isThere = ({ status, sig, seen }) => {
    const place = placeOf(status);
    return Boolean(sig && sig !== old && seen && place !== null && place !== placeOf(before));
  };
  const end = after.at(-1);
  return { shown: end?.seen ? since(after.find(isThere), start) : null, status: end?.status ?? "" };
}

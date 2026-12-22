import type { BoardGauge } from "../gauges";
import type { BoardProject } from "../projects";
import { findProjectViewKey } from "../projects";

// What the street shows (docs/control-board.md, "The street"), made from the same lists the
// board's keys and counts read, so the two never disagree. Pure: the page gets a street, then only
// what changed in it, and the only words that reach it are the signs, letters and digits.

/** Shops the street has room for. More projects than this at once stay on the board's keys only. */
export const STREET_SPOTS = 24;
/** Chats that show behind one shop's glass. The rest are in its counts. */
export const SHOP_SEATS = 8;
const SIGN_LENGTH = 7;
/** Chats that belong to no project share one shop. */
export const NO_PROJECT_SHOP = "no-project";

export type StreetPersonState = "ask" | "fail" | "done" | "work";
export type StreetWeather = "dry" | "rain" | "storm";

export interface StreetPerson {
  /** The chat's key, `serverId:workspaceId`. */
  id: string;
  /** Kept while the chat is here, so nobody hops about when another one leaves. */
  seat: number;
  state: StreetPersonState;
  manager: boolean;
}

export interface StreetShop {
  /** The project's view key, as the board's project page takes it. */
  id: string;
  spot: number;
  sign: string;
  /** Something goes on here; else the shop is shut and its light is low. */
  open: boolean;
  asks: number;
  working: number;
  finished: number;
  failed: number;
  /** When the chat that waits longest started to wait, in ms. */
  since: number | null;
  /** Agents at work inside its chats, under the chats' own agents. */
  helpers: number;
  people: StreetPerson[];
}

export interface StreetTotals {
  asks: number;
  working: number;
  finished: number;
  failed: number;
}

export interface Street {
  shops: StreetShop[];
  weather: StreetWeather;
  /** Scheduled runs at work. */
  drones: number;
  totals: StreetTotals;
}

export interface StreetPatch {
  shops: StreetShop[];
  gone: string[];
  weather: StreetWeather;
  drones: number;
}

/** Where a project stands, kept on the device: it keeps its spot, its sign and so its colours. */
export interface StreetSpot {
  spot: number;
  sign: string;
  /** When it was last open, in ms, to the hour. */
  seen: number;
}
export type StreetMemory = Record<string, StreetSpot>;

interface ChatInput {
  key: string;
  serverId: string;
  projectId: string | null;
}

export interface StreetInput {
  projects: readonly (BoardProject & { projectName: string })[];
  waiting: readonly (ChatInput & { waitingSince: number | null })[];
  working: readonly ChatInput[];
  ready: readonly (ChatInput & { kind: "finished" | "failed" })[];
  /** Keys of the chats whose own agent runs other agents. */
  managers: ReadonlySet<string>;
  /** Agents at work under a chat's own agent, by chat key. */
  helpers: ReadonlyMap<string, number>;
  drones: number;
  gauges: readonly Pick<BoardGauge, "key" | "usedPct">[];
  now: number;
}

/** Letters and digits only, no accents: "Bible scroll app" is BIBLE, "đi chợ" is DI. */
export function streetSign(name: string, taken: ReadonlySet<string>, spot: number): string {
  const plain = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "D")
    .toUpperCase();
  const words = plain.match(/[A-Z0-9]+/g) ?? [];
  const first = (words[0] ?? "").slice(0, SIGN_LENGTH);
  const joined = words.join("").slice(0, SIGN_LENGTH);
  const numbered = `${first.slice(0, SIGN_LENGTH - 2)}${spot + 1}`;
  // A name in another script has no letter the neon tube can bend: its shop shows its number.
  if (!first) return `NO${spot + 1}`;
  return [first, joined, numbered].find((sign) => !taken.has(sign)) ?? numbered;
}

const HOUR_MS = 3_600_000;

interface OpenShop {
  id: string;
  name: string;
  /** Lower comes first when there is not room for all. */
  rank: number;
}

function freeSpot(memory: StreetMemory): number | null {
  const used = new Set(Object.values(memory).map((entry) => entry.spot));
  for (let spot = 0; spot < STREET_SPOTS; spot += 1) if (!used.has(spot)) return spot;
  return null;
}

/** The project that has been shut the longest, of those not open now. */
function longestShut(memory: StreetMemory, open: ReadonlySet<string>): string | null {
  let found: string | null = null;
  for (const id of Object.keys(memory)) {
    if (open.has(id)) continue;
    if (found === null || memory[id].seen < memory[found].seen) found = id;
  }
  return found;
}

/**
 * Gives every open project a spot and keeps the ones it has. A new one takes the first free spot,
 * then the spot of the project that has been shut the longest; with every spot open it gets none.
 * Returns the same memory when nothing changed.
 */
export function assignSpots(
  memory: StreetMemory,
  open: readonly OpenShop[],
  now: number,
): StreetMemory {
  const openIds = new Set(open.map((shop) => shop.id));
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const next = { ...memory };
  let changed = false;
  const byRank = [...open].sort((a, b) => a.rank - b.rank);
  for (const shop of byRank) {
    const known = next[shop.id];
    if (known) {
      if (known.seen === hour) continue;
      next[shop.id] = { ...known, seen: hour };
      changed = true;
      continue;
    }
    let spot = freeSpot(next);
    if (spot === null) {
      const leaves = longestShut(next, openIds);
      if (leaves === null) continue;
      spot = next[leaves].spot;
      delete next[leaves];
    }
    const taken = new Set(Object.values(next).map((entry) => entry.sign));
    next[shop.id] = { spot, sign: streetSign(shop.name, taken, spot), seen: hour };
    changed = true;
  }
  return changed ? next : memory;
}

const RANK: Record<StreetPersonState, number> = { ask: 0, fail: 1, done: 2, work: 3 };

interface Chat {
  key: string;
  state: StreetPersonState;
  since: number | null;
}

function seatPeople(
  chats: readonly Chat[],
  managers: ReadonlySet<string>,
  before: readonly StreetPerson[],
): StreetPerson[] {
  const shown = [...chats].sort((a, b) => RANK[a.state] - RANK[b.state]).slice(0, SHOP_SEATS);
  const seats = new Map<string, number>();
  for (const person of before) {
    if (shown.some((chat) => chat.key === person.id)) seats.set(person.id, person.seat);
  }
  const used = new Set(seats.values());
  let free = 0;
  return shown.map((chat) => {
    let seat = seats.get(chat.key);
    if (seat === undefined) {
      while (used.has(free)) free += 1;
      seat = free;
      used.add(seat);
    }
    return { id: chat.key, seat, state: chat.state, manager: managers.has(chat.key) };
  });
}

/** Dry under half of the 5 hour limit, rain over it, a storm from 80 %; unknown is rain. */
export function streetWeather(gauges: StreetInput["gauges"]): StreetWeather {
  // A gauge's key ends in its window's id; every source names the short window five_hour.
  const used = gauges.flatMap((gauge) => (/five.?hour$/.test(gauge.key) ? [gauge.usedPct] : []));
  if (used.length === 0) return "rain";
  const most = Math.max(...used);
  if (most >= 80) return "storm";
  return most >= 50 ? "rain" : "dry";
}

function groupChats(input: StreetInput): Map<string, Chat[]> {
  const groups = new Map<string, Chat[]>();
  const add = (chat: ChatInput, state: StreetPersonState, since: number | null) => {
    const id = findProjectViewKey(input.projects, chat) ?? NO_PROJECT_SHOP;
    const list = groups.get(id);
    const entry = { key: chat.key, state, since };
    if (list) list.push(entry);
    else groups.set(id, [entry]);
  };
  for (const chat of input.waiting) add(chat, "ask", chat.waitingSince);
  for (const chat of input.ready) add(chat, chat.kind === "failed" ? "fail" : "done", null);
  for (const chat of input.working) add(chat, "work", null);
  return groups;
}

function count(chats: readonly Chat[], state: StreetPersonState): number {
  return chats.filter((chat) => chat.state === state).length;
}

function makeShop(
  id: string,
  place: StreetSpot,
  chats: readonly Chat[],
  before: StreetShop | undefined,
  input: Pick<StreetInput, "managers" | "helpers">,
): StreetShop {
  const waits = chats.flatMap((chat) => (chat.since === null ? [] : [chat.since]));
  return {
    id,
    spot: place.spot,
    sign: place.sign,
    open: chats.length > 0,
    asks: count(chats, "ask"),
    working: count(chats, "work"),
    finished: count(chats, "done"),
    failed: count(chats, "fail"),
    since: waits.length > 0 ? Math.min(...waits) : null,
    helpers: chats.reduce((sum, chat) => sum + (input.helpers.get(chat.key) ?? 0), 0),
    people: seatPeople(chats, input.managers, before?.people ?? []),
  };
}

/** The street of now. `before` keeps people in their seats; `memory` keeps shops on their spots. */
export function buildStreet(
  input: StreetInput,
  memory: StreetMemory,
  before: Street | null,
): { street: Street; memory: StreetMemory } {
  const groups = groupChats(input);
  const names = new Map(input.projects.map((project) => [project.viewKey, project.projectName]));
  const open = [...groups].map(([id, chats]) => ({
    id,
    name: names.get(id) ?? "Chats",
    rank: Math.min(...chats.map((chat) => RANK[chat.state])),
  }));
  const nextMemory = assignSpots(memory, open, input.now);
  const was = new Map(before?.shops.map((shop) => [shop.id, shop]));
  const shops = Object.entries(nextMemory).map(([id, place]) =>
    makeShop(id, place, groups.get(id) ?? [], was.get(id), input),
  );
  shops.sort((a, b) => a.spot - b.spot);
  const failed = input.ready.filter((chat) => chat.kind === "failed").length;
  return {
    memory: nextMemory,
    street: {
      shops,
      weather: streetWeather(input.gauges),
      drones: input.drones,
      totals: {
        asks: input.waiting.length,
        working: input.working.length,
        finished: input.ready.length - failed,
        failed,
      },
    },
  };
}

/** The street before the board has opened: every shop it remembers, shut. */
export function rememberedStreet(memory: StreetMemory): Street {
  return buildStreet(
    {
      projects: [],
      waiting: [],
      working: [],
      ready: [],
      managers: new Set(),
      helpers: new Map(),
      drones: 0,
      gauges: [],
      now: 0,
    },
    memory,
    null,
  ).street;
}

/** What to tell a page that knows `before`; null when it knows it all. Everything for a new page. */
export function diffStreet(before: Street | null, next: Street): StreetPatch | null {
  const was = new Map(before?.shops.map((shop) => [shop.id, JSON.stringify(shop)]));
  const shops = next.shops.filter((shop) => was.get(shop.id) !== JSON.stringify(shop));
  const ids = new Set(next.shops.map((shop) => shop.id));
  const gone = [...was.keys()].filter((id) => !ids.has(id));
  const same =
    before !== null &&
    shops.length === 0 &&
    gone.length === 0 &&
    before.weather === next.weather &&
    before.drones === next.drones;
  if (same) return null;
  return { shops, gone, weather: next.weather, drones: next.drones };
}

/** What a tap means, if the street has it: a page can say anything, so an unknown id is nothing. */
export function findTapped(
  street: Street | null,
  tap: { target: "chat" | "shop"; id: string },
): { shop: StreetShop; person: StreetPerson | null } | null {
  for (const shop of street?.shops ?? []) {
    if (tap.target === "shop") {
      if (shop.id === tap.id) return { shop, person: null };
      continue;
    }
    const person = shop.people.find((entry) => entry.id === tap.id);
    if (person) return { shop, person };
  }
  return null;
}

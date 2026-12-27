import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { isNative } from "@/constants/platform";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { OutboxEntrySchema, type OutboxEntry } from "./model";

/**
 * The to-send list on the device. On web every window and tab of the app shares it, so each entry
 * belongs to one window: the one that holds its Web Lock. The browser frees the locks of a window
 * that closes or reloads. A phone has one window, and a page over plain http has no Web Locks:
 * there, every entry is this window's.
 */
const LIST_NAME = "paseo-send-outbox";
const LIST_VERSION = 1;

type SavedEntries = Record<string, OutboxEntry>;

const storage = createValidatedPersistStorage(
  AsyncStorage,
  z.strictObject({ entries: z.record(z.string(), OutboxEntrySchema) }),
);

interface Claim {
  isOurs: Promise<void>;
  release: () => void;
}

const claims = new Map<string, Claim>();
let lastAccess: Promise<unknown> = Promise.resolve();

const locks: LockManager | undefined = globalThis.navigator?.locks;

/** Waits for an entry another window holds, for as long as that window is open. */
function claim(id: string): Promise<void> {
  const held = claims.get(id);
  if (held) return held.isOurs;
  let letGo = () => {};
  // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
  const isReleased = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const isOurs = new Promise<void>((resolve) => {
    const hold = () => {
      resolve();
      return isReleased;
    };
    void (locks?.request(`${LIST_NAME}:${id}`, hold) ?? hold());
  });
  claims.set(id, { isOurs, release: letGo });
  return isOurs;
}

function release(id: string): void {
  claims.get(id)?.release();
  claims.delete(id);
}

/**
 * The list as a phone last read or wrote it: nothing else writes there. A new entry goes to the
 * device within the tap on Send then. Even a moment later React may draw for a third of a second,
 * and an app closed in that time had emptied its box and saved no message.
 */
let known: SavedEntries | null = null;

async function read(): Promise<SavedEntries> {
  if (known) return known;
  const entries = (await storage.getItem(LIST_NAME))?.state.entries ?? {};
  if (isNative) known = entries;
  return entries;
}

async function write(entries: SavedEntries): Promise<void> {
  if (isNative) known = entries;
  await storage.setItem(LIST_NAME, { state: { entries }, version: LIST_VERSION });
}

/** One access at a time, over all windows: a change reads the list and writes it back whole. */
function inTurn<T>(access: () => Promise<T>): Promise<T> {
  const result = lastAccess.then(() => locks?.request(LIST_NAME, access) ?? access());
  lastAccess = result.catch(() => undefined);
  return result;
}

export function readSavedList(): Promise<SavedEntries> {
  return inTurn(read);
}

export function saveEntry(entry: OutboxEntry): Promise<void> {
  if (known) {
    void claim(entry.id);
    return write({ ...known, [entry.id]: entry });
  }
  return inTurn(async () => {
    await claim(entry.id);
    const saved = await read();
    await write({ ...(known ?? saved), [entry.id]: entry });
  });
}

export function dropEntry(id: string): Promise<void> {
  return inTurn(async () => {
    const saved = await read();
    const { [id]: _dropped, ...entries } = known ?? saved;
    await write(entries);
    release(id);
  });
}

/** Resolves once the entry is this window's, or with null when the window that had it ended it. */
async function takeOver(id: string): Promise<OutboxEntry | null> {
  await claim(id);
  const entry = (await readSavedList())[id];
  if (entry) return entry;
  release(id);
  return null;
}

/** Hands over every entry on the list that no other open window has, now and as windows close. */
export function takeOverSavedEntries(onEntry: (entry: OutboxEntry) => void): void {
  const look = async () => {
    for (const { id } of Object.values(await readSavedList())) {
      if (claims.has(id)) continue;
      void takeOver(id).then((entry) => entry && onEntry(entry));
    }
  };
  // Without locks every tab would take what another one just saved.
  if (locks && typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key === LIST_NAME) void look();
    });
  }
  void look();
}

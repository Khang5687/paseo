import { useCallback, useSyncExternalStore } from "react";
import type { CardMessage } from "../shared/approval";
import { addressesIn, sameList } from "../shared/mail";
import { chooseOpen, lastOpenIn, useKeepOpen } from "./open-place";

/** One message he is typing in. */
export interface Draft extends Edit {
  index: number;
  /** Of an email: the part he has open. */
  field?: MailField;
}
export type MailField = "to" | "cc" | "subject" | "body";

/** How he wants one message: his text, and the files he took off, by `index`. */
export interface Edit {
  text: string;
  without: readonly number[];
  /** Whom an email goes to, as he typed it. Unset: as it was asked. */
  to?: string;
  cc?: string;
}

/** What he changed but did not send yet, by message. Null for one he removed. */
export type Changes = ReadonlyMap<number, Edit | null>;
const NO_CHANGES: Changes = new Map();

/** What the owner did to one card on this device. */
interface CardMemory {
  /** Unset until he folds it, or opens this one or another. */
  folded?: boolean;
  draft?: Draft;
  changes?: Changes;
  /** What a removed message was, for when he puts it back. */
  removed?: ReadonlyMap<number, Edit>;
}

const memory = new Map<string, CardMemory>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function change(id: string, next: CardMemory): void {
  memory.set(id, { ...memory.get(id), ...next });
  for (const listener of listeners) listener();
}

/**
 * Kept outside the component: the card unmounts when he looks at another chat or at a file, and his
 * half-written text must still be there when he comes back.
 */
export function useDraft(id: string): Draft | undefined {
  const read = useCallback(() => memory.get(id)?.draft, [id]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useChanges(id: string): Changes {
  const read = useCallback(() => memory.get(id)?.changes ?? NO_CHANGES, [id]);
  return useSyncExternalStore(subscribe, read, read);
}

/** The same, at the moment of a tap: the words of the box he just left are in it. */
export const changesNow = (id: string): Changes => memory.get(id)?.changes ?? NO_CHANGES;

/** He has words or files here that the host does not know. */
export const hasEdits = (id: string): boolean => {
  const { draft, changes } = memory.get(id) ?? {};
  return draft !== undefined || (changes?.size ?? 0) > 0;
};

/** What he types. The last key can come after Cancel, and must not bring the edit back. */
export function changeDraft(id: string, next: Partial<Edit>): void {
  const draft = memory.get(id)?.draft;
  if (draft) change(id, { draft: { ...draft, ...next } });
}

export const setDraft = (id: string, draft: Draft | undefined): void => change(id, { draft });

/** Keeps his words as a change. Once the edit ended, a late call does nothing. */
export function endDraft(id: string, { index, field: _field, ...typed }: Draft, asked: Asked): void {
  if (!memory.get(id)?.draft) return;
  change(id, { draft: undefined });
  const edit = { ...typed, text: typed.text.trimEnd() };
  setChange(id, index, isChange(edit, asked) ? edit : undefined);
}

/** `edit` undefined takes his change back. */
export function setChange(id: string, index: number, edit: Edit | null | undefined): void {
  const changes = new Map(memory.get(id)?.changes);
  if (edit === undefined) changes.delete(index);
  else changes.set(index, edit);
  change(id, { changes });
}

/** Takes the message he is typing in out of the send. */
export function removeMessage(id: string, { index, text, without }: Draft): void {
  change(id, { removed: new Map(memory.get(id)?.removed).set(index, { text, without }), draft: undefined });
  setChange(id, index, null);
}

/** The words of a message he removed, as he left them. */
export const removedText = (id: string, index: number): string | undefined => memory.get(id)?.removed?.get(index)?.text;

/** Puts it back as it was when he removed it. */
export function putMessageBack(id: string, index: number, asked: Asked): void {
  const kept = memory.get(id)?.removed?.get(index);
  setChange(id, index, kept && isChange(kept, asked) ? kept : undefined);
}

type Asked = Pick<CardMessage, "text" | "mail">;
const isOther = (typed: string | undefined, asked: readonly string[] = []): boolean => typed !== undefined && !sameList(addressesIn(typed), asked);
export const isChange = ({ text, without, to, cc }: Edit, asked: Asked): boolean =>
  text.trimEnd() !== asked.text.trimEnd() || without.length > 0 || isOther(to, asked.mail?.to) || isOther(cc, asked.mail?.cc);

/** His changes are on the host now. A card that he said yes to folds by itself. */
export const forgetEdits = (id: string): void =>
  change(id, { draft: undefined, changes: undefined, removed: undefined, folded: undefined });

/** He took his yes back in the list, so it asks him again, though he folded it before. */
export const askAnew = (id: string): void => change(id, { folded: undefined });

/** He stopped its countdown, so he wants to see it, though he folded the same card before. */
export const keepOpen = (id: string): void => change(id, { folded: false });

/** Which one of a chat's open cards shows in full. */
export function useOpenCard(
  chat: string,
  ready: boolean,
  cards: readonly { key: string; id: string; quiet: boolean }[],
): {
  openKey: string | null;
  /** He opened it, as opposed to one that opens by itself. */
  opened: boolean;
  open(key: string | null): void;
} {
  const folded = (key: string) => memory.get(key)?.folded;
  const read = () => {
    const candidates = cards.map((card) => ({ ...card, folded: folded(card.key), typed: memory.get(card.id)?.draft !== undefined }));
    return chooseOpen(candidates, lastOpenIn(chat))?.key ?? null;
  };
  const openKey = useSyncExternalStore(subscribe, read, read);
  useKeepOpen(chat, ready, cards.find(({ key }) => key === openKey)?.id);
  // Read on its own: his tap on the row of the card whose turn it is changes only this.
  const isOpened = () => openKey !== null && folded(openKey) === false;
  return {
    openKey,
    opened: useSyncExternalStore(subscribe, isOpened, isOpened),
    // Folding one folds all: another card must not jump into its place.
    open: (chosen) => cards.forEach(({ key }) => change(key, { folded: key !== chosen })),
  };
}

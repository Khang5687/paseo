// What the agent may hand in for a message he said yes to before the job was done.
import { CHECK_SAID_NO } from "../shared/approval";
import { blanksOf, fillIn } from "../shared/blanks";
import { keptOf, notesOf } from "./content";
import { editCommand, notedOf } from "./rewrite";
import type { SendMessage, SendRecord } from "./store";

/** What the agent hands in when its job is done. */
export interface FillRequest {
  id: string;
  profile: string;
  values: Record<string, string>;
  files: string[];
  /** The project's own check said no to the files, and why. */
  refused: string | null;
  /** The agent cannot fill all of it, and why. The owner gets the card with the gaps. */
  giveUp: string | null;
}

/** What fits in a blank, in characters. */
const FEW_WORDS = 40;
const SENTENCE = 200;

const nameOf = (path: string): string => path.split("/").pop() ?? path;

/** Where one of its files goes. */
export interface Slot {
  message: SendMessage;
  at: number;
  from: string;
}

/**
 * Checks the call before it changes anything. A mistake in it throws, and the agent can run it right. `slots` are
 * the files to copy in.
 */
export function readFill(record: SendRecord, req: FillRequest): { values: Record<string, string>; slots: Slot[] } {
  const { job } = record;
  if (!job) throw new Error("this send was not asked for with --when-done");
  if (record.state === "rewriting") {
    const commands = notedOf(record).map(({ number }) => editCommand(record, number));
    throw new Error(`the owner wrote you a note in the text first. Hand in your edit, then run this again:\n${commands.join("\n")}`);
  }
  if (record.state !== "armed" && record.state !== "waiting") throw new Error(`this send is over: ${record.state}`);
  if (job.done) throw new Error("this send was filled already. If it is wrong, take it back and ask for a new one");
  const strange = Object.keys(req.values).find((name) => !job.blanks.includes(name));
  if (strange !== undefined) {
    throw new Error(`no blank {${strange}}; this send has ${job.blanks.map((name) => `{${name}}`).join(", ") || "none"}`);
  }
  const promised = record.messages.flatMap((m) => m.attachments.flatMap((a) => (a.later ? [a.name] : [])));
  const files = new Map(req.files.map((path) => [nameOf(path), path]));
  const other = [...files.keys()].find((name) => !promised.includes(name));
  if (other !== undefined) throw new Error(`the card says ${promised.join(", ") || "no file"}, not ${other}`);

  const values = Object.fromEntries(
    Object.entries(req.values).flatMap(([name, value]) => (value.trim() === "" ? [] : [[name, value.trim()]])),
  );
  const kept = keptOf(record);
  // In a value it would count as words of the agent, and his note would go out with it.
  const notes = kept.flatMap((message) => notesOf(record, message).map(({ text }) => text));
  const same = Object.keys(values).find((name) => notes.some((note) => values[name]?.includes(note)));
  if (same !== undefined) throw new Error(`{${same}} holds a note that the owner wrote to you: ${values[same]}. Write it without the braces`);
  const wanted = kept.flatMap((message) =>
    message.attachments.flatMap((a, at) => (a.later && !a.off ? [{ message, at, name: a.name }] : [])),
  );
  const missing = [
    ...blanksOf(kept.map((m) => m.text)).flatMap((name) => (job.blanks.includes(name) && !Object.hasOwn(values, name) ? [`{${name}}`] : [])),
    ...wanted.flatMap(({ name }) => (files.has(name) ? [] : [name])),
  ];
  if (missing.length > 0 && req.giveUp === null) throw new Error(`still open: ${missing.join(", ")}`);
  const slots = wanted.flatMap(({ message, at, name }) => {
    const from = files.get(name);
    return from === undefined ? [] : [{ message, at, from }];
  });
  return { values, slots };
}

/** What the agent and the project's check say, as a quote on one line: it must not read like the card's own words. */
export function foreignWords({ giveUp, refused }: Pick<FillRequest, "giveUp" | "refused">): string[] {
  const quote = (words: string): string => {
    const line = words.replace(/[\s\p{C}\p{Zl}\p{Zp}"]+/gu, " ").trim();
    return `"${[...line].length > SENTENCE ? `${[...line].slice(0, SENTENCE).join("")}…` : line}"`;
  };
  return [
    ...(giveUp === null ? [] : [`the agent could not finish it: ${quote(giveUp)}`]),
    ...(refused === null ? [] : [`${CHECK_SAID_NO}: ${quote(refused.replace(`${CHECK_SAID_NO}: `, ""))}`]),
  ];
}

/** Why the values are more than he said yes to. Empty when they fit their blanks. */
export function tooMuch(values: Readonly<Record<string, string>>, sentence: string | null): string[] {
  return Object.entries(values).flatMap(([name, value]) => {
    // Invisible characters can turn a number around on the screen, and a line break makes room for a second message.
    if (/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return [`{${name}} holds more than one line of plain text`];
    const length = [...value].length;
    const most = name === sentence ? SENTENCE : FEW_WORDS;
    return length > most ? [`{${name}} is ${length} characters long, and the blank holds ${most}`] : [];
  });
}

/** Puts the text of each message together from the fixed words and the values. */
export function putIn(record: SendRecord, values: Readonly<Record<string, string>>): void {
  for (const message of keptOf(record)) {
    // His words and the agent's differ by what he changed, not by what the job brought.
    if (message.originalText !== null) message.originalText = fillIn(message.originalText, values);
    if (message.beforeRewrite !== null) message.beforeRewrite = fillIn(message.beforeRewrite, values);
    const here = blanksOf([message.text]).filter((name) => record.job?.blanks.includes(name));
    if (here.length > 0) {
      const own = Object.fromEntries(here.flatMap((name) => (Object.hasOwn(values, name) ? [[name, values[name] ?? ""]] : [])));
      message.filled = { template: message.text, values: own };
      message.text = fillIn(message.text, own);
    }
    if (message.originalText === message.text) message.originalText = null;
  }
}

import {
  ReadyAtPushEntrySchema,
  type ReadyAtPushEntry,
} from "@getpaseo/protocol/ready-at-push/schemas";
import { z } from "zod";

const LogSchema = z.array(z.looseObject({ serverId: z.string() }).and(ReadyAtPushEntrySchema));

export interface ReadyLogPort {
  unsent: () => string;
  sent: (entries: string) => void;
  /** False when the host cannot be reached now, or does not keep the log. */
  send: (serverId: string, entries: ReadyAtPushEntry[]) => Promise<boolean>;
}

/** Hands each host the log of the work its pushes caused (docs/ready-at-push.md). */
export async function sendReadyLog(port: ReadyLogPort): Promise<void> {
  const given = port.unsent();
  const all = z.array(z.unknown()).parse(JSON.parse(given));
  const entries = LogSchema.parse(all);
  for (const serverId of new Set(entries.map((entry) => entry.serverId))) {
    const isOfHost = (_: unknown, index: number) => entries[index].serverId === serverId;
    if (await port.send(serverId, entries.filter(isOfHost))) {
      port.sent(JSON.stringify(all.filter(isOfHost)));
    }
  }
}

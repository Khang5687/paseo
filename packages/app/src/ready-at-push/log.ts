import {
  ReadyAtPushEntrySchema,
  type ReadyAtPushEntry,
} from "@getpaseo/protocol/ready-at-push/schemas";
import { z } from "zod";

const LogEntrySchema = z.looseObject({ serverId: z.string() }).and(ReadyAtPushEntrySchema);

export interface ReadyLogPort {
  unsent: () => string;
  sent: (entries: string) => void;
  /** False when the host cannot be reached now, or does not keep the log. */
  send: (serverId: string, entries: ReadyAtPushEntry[]) => Promise<boolean>;
}

/** Hands each host the log of the work its pushes caused (docs/ready-at-push.md). */
export async function sendReadyLog(port: ReadyLogPort): Promise<void> {
  const saved = z.array(z.unknown()).parse(JSON.parse(port.unsent()));
  const log = saved.flatMap((raw) => {
    const { data } = LogEntrySchema.safeParse(raw);
    return data ? [{ raw, data }] : [];
  });
  for (const serverId of new Set(log.map(({ data }) => data.serverId))) {
    const own = log.filter(({ data }) => data.serverId === serverId);
    if (
      await port.send(
        serverId,
        own.map(({ data }) => data),
      )
    ) {
      port.sent(JSON.stringify(own.map(({ raw }) => raw)));
    }
  }
}
